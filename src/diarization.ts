import { Worker } from 'worker_threads';
import { EventEmitter } from 'events';
import { fileURLToPath } from 'url';

const RING_BUFFER_SECONDS = 30;
const SAMPLE_RATE = 16000;
const RING_BUFFER_CAPACITY = RING_BUFFER_SECONDS * SAMPLE_RATE; // 480,000 samples
const DIARIZE_INTERVAL_MS = 5000;
const MIN_SAMPLES = SAMPLE_RATE * 2; // Need at least 2s of audio

// --- Audio Ring Buffer ---

class AudioRingBuffer {
  private buffer: Float32Array;
  private writePos = 0;
  filled = 0;
  totalWritten = 0;
  private capacity: number;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.buffer = new Float32Array(capacity);
  }

  push(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i++) {
      this.buffer[this.writePos] = samples[i];
      this.writePos = (this.writePos + 1) % this.capacity;
    }
    this.totalWritten += samples.length;
    this.filled = Math.min(this.filled + samples.length, this.capacity);
  }

  snapshot(): { samples: Float32Array; sampleCount: number; totalWritten: number } {
    const count = this.filled;
    const result = new Float32Array(count);

    if (count <= 0) return { samples: result, sampleCount: 0, totalWritten: this.totalWritten };

    // Start reading from the oldest sample
    const readStart = (this.writePos - count + this.capacity) % this.capacity;

    if (readStart + count <= this.capacity) {
      // Contiguous — single copy
      result.set(this.buffer.subarray(readStart, readStart + count));
    } else {
      // Wraps around — two copies
      const firstChunk = this.capacity - readStart;
      result.set(this.buffer.subarray(readStart, this.capacity), 0);
      result.set(this.buffer.subarray(0, count - firstChunk), firstChunk);
    }

    return { samples: result, sampleCount: count, totalWritten: this.totalWritten };
  }
}

// --- Types ---

export interface DiarizationSegment {
  startMs: number;
  endMs: number;
  speaker: number;
}

// --- Diarization Coordinator ---

export class DiarizationCoordinator extends EventEmitter {
  private worker: Worker | null = null;
  private ringBuffer = new AudioRingBuffer(RING_BUFFER_CAPACITY);
  private timer: ReturnType<typeof setInterval> | null = null;
  private pendingJobId: number | null = null;
  private nextJobId = 0;
  private meetingStartMs = 0;
  latestSegments: DiarizationSegment[] = [];
  private bufferWindowStartMs = 0;

  async start(modelsDir: string, meetingStartMs: number): Promise<void> {
    this.meetingStartMs = meetingStartMs;

    const workerPath = fileURLToPath(new URL('./diarize-worker.ts', import.meta.url));

    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Diarization worker failed to start within 10s'));
      }, 10_000);

      try {
        this.worker = new Worker(workerPath, {
          workerData: { modelsDir },
          execArgv: ['--import', 'tsx'],
        });
      } catch (err) {
        clearTimeout(timeout);
        reject(err);
        return;
      }

      this.worker.on('message', (msg: any) => {
        if (msg.type === 'ready') {
          clearTimeout(timeout);
          this.timer = setInterval(() => this.requestDiarization(), DIARIZE_INTERVAL_MS);
          resolve();
        } else if (msg.type === 'init-error') {
          clearTimeout(timeout);
          this.worker = null;
          reject(new Error(`Worker init failed: ${msg.message}`));
        } else if (msg.type === 'result') {
          this.handleResult(msg);
        } else if (msg.type === 'error') {
          this.pendingJobId = null;
          this.emit('error', `Diarization error: ${msg.message}`);
        }
      });

      this.worker.on('error', (err) => {
        clearTimeout(timeout);
        this.emit('error', `Worker error: ${err.message}`);
        this.worker = null;
        reject(err);
      });

      this.worker.on('exit', (code) => {
        if (code !== 0) {
          this.emit('error', `Worker exited with code ${code}`);
        }
        this.worker = null;
      });
    });
  }

  pushAudio(samples: Float32Array): void {
    this.ringBuffer.push(samples);
  }

  private requestDiarization(): void {
    if (!this.worker || this.pendingJobId !== null) return;
    if (this.ringBuffer.filled < MIN_SAMPLES) return;

    const { samples, sampleCount, totalWritten } = this.ringBuffer.snapshot();

    this.bufferWindowStartMs =
      this.meetingStartMs + ((totalWritten - sampleCount) / SAMPLE_RATE) * 1000;

    const jobId = this.nextJobId++;
    this.pendingJobId = jobId;

    // Transfer ownership of the Float32Array buffer to the worker
    this.worker.postMessage(
      { type: 'diarize', jobId, samples },
      [samples.buffer as ArrayBuffer]
    );
  }

  private handleResult(msg: any): void {
    this.pendingJobId = null;

    this.latestSegments = msg.segments.map((seg: any) => ({
      startMs: this.bufferWindowStartMs + seg.start * 1000,
      endMs: this.bufferWindowStartMs + seg.end * 1000,
      speaker: seg.speaker,
    }));

    this.emit('diarization-result');
  }

  getSpeakerAt(timeMs: number): number {
    // Find exact match (segment that contains this time)
    for (const seg of this.latestSegments) {
      if (seg.startMs <= timeMs && timeMs <= seg.endMs) {
        return seg.speaker;
      }
    }

    // Find nearest preceding segment (most recent speaker)
    let bestSeg: DiarizationSegment | null = null;
    for (const seg of this.latestSegments) {
      if (seg.endMs <= timeMs) {
        if (!bestSeg || seg.endMs > bestSeg.endMs) {
          bestSeg = seg;
        }
      }
    }

    return bestSeg?.speaker ?? -1;
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.worker) {
      this.worker.postMessage({ type: 'shutdown' });
      this.worker.terminate();
      this.worker = null;
    }
    this.latestSegments = [];
  }
}
