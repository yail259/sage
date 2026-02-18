/**
 * Diarization Benchmark Harness
 *
 * Feeds a WAV file through the sherpa-onnx diarization worker and compares
 * output against RTTM ground truth. Computes Diarization Error Rate (DER).
 *
 * Usage:
 *   npx tsx src/diarization-bench.ts [fixtures/fixture.wav] [fixtures/fixture.rttm]
 *
 * Options:
 *   --sweep   Run a parameter sweep over clustering thresholds
 */

import { Worker } from "worker_threads";
import { fileURLToPath } from "url";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

// --- Config ---
const MODELS_DIR = path.resolve("models");
const SAMPLE_RATE = 16000;
const DEFAULT_WAV = path.resolve("fixtures/fixture.wav");
const DEFAULT_RTTM = path.resolve("fixtures/fixture.rttm");

// --- Types ---
interface Segment {
  start: number; // seconds
  end: number;
  speaker: string;
}

interface WorkerSegment {
  start: number;
  end: number;
  speaker: number;
}

interface DERResult {
  totalSpeechMs: number;
  missedMs: number;
  falseAlarmMs: number;
  confusionMs: number;
  der: number; // 0-1
}

// --- RTTM Parser ---
function parseRttm(rttmPath: string): Segment[] {
  const lines = fs.readFileSync(rttmPath, "utf-8").trim().split("\n");
  return lines.map((line) => {
    const parts = line.split(/\s+/);
    // SPEAKER file 1 start duration <NA> <NA> speaker <NA> <NA>
    return {
      start: parseFloat(parts[3]),
      end: parseFloat(parts[3]) + parseFloat(parts[4]),
      speaker: parts[7],
    };
  });
}

// --- WAV Loader ---
function loadWavAsFloat32(wavPath: string): Float32Array {
  // Use sox to ensure correct format (16kHz mono 16-bit LE raw)
  const rawBuf = execSync(
    `sox "${wavPath}" -t raw -r ${SAMPLE_RATE} -c 1 -b 16 -e signed-integer -`,
    { maxBuffer: 100 * 1024 * 1024 }
  );
  const samples = new Float32Array(rawBuf.length / 2);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = rawBuf.readInt16LE(i * 2) / 32768;
  }
  return samples;
}

// --- DER Computation ---
// Discretizes time at 100ms resolution and computes error components.
function computeDER(
  groundTruth: Segment[],
  hypothesis: Segment[],
  totalDurationSec: number
): DERResult {
  const RESOLUTION_MS = 100;
  const totalFrames = Math.ceil((totalDurationSec * 1000) / RESOLUTION_MS);

  // Build frame-level labels
  const gtFrames: (string | null)[] = new Array(totalFrames).fill(null);
  const hyFrames: (string | null)[] = new Array(totalFrames).fill(null);

  for (const seg of groundTruth) {
    const startFrame = Math.floor((seg.start * 1000) / RESOLUTION_MS);
    const endFrame = Math.ceil((seg.end * 1000) / RESOLUTION_MS);
    for (let f = startFrame; f < endFrame && f < totalFrames; f++) {
      gtFrames[f] = seg.speaker;
    }
  }

  for (const seg of hypothesis) {
    const startFrame = Math.floor((seg.start * 1000) / RESOLUTION_MS);
    const endFrame = Math.ceil((seg.end * 1000) / RESOLUTION_MS);
    for (let f = startFrame; f < endFrame && f < totalFrames; f++) {
      hyFrames[f] = seg.speaker;
    }
  }

  // Find optimal speaker mapping (GT speaker → HY speaker)
  // by trying all permutations for small speaker counts
  const gtSpeakers = [...new Set(groundTruth.map((s) => s.speaker))];
  const hySpeakers = [...new Set(hypothesis.map((s) => s.speaker))];

  // Build confusion matrix
  const cooccurrence = new Map<string, Map<string, number>>();
  for (const gs of gtSpeakers) {
    cooccurrence.set(gs, new Map());
    for (const hs of hySpeakers) {
      cooccurrence.get(gs)!.set(hs, 0);
    }
  }

  for (let f = 0; f < totalFrames; f++) {
    if (gtFrames[f] && hyFrames[f]) {
      const map = cooccurrence.get(gtFrames[f]!);
      if (map) {
        map.set(hyFrames[f]!, (map.get(hyFrames[f]!) || 0) + 1);
      }
    }
  }

  // Greedy mapping: for each GT speaker, pick the HY speaker with most overlap
  const mapping = new Map<string, string>();
  const usedHy = new Set<string>();

  // Sort GT speakers by most total frames (map largest speakers first)
  const gtBySize = [...gtSpeakers].sort((a, b) => {
    const aTotal = [...(cooccurrence.get(a)?.values() || [])].reduce((s, v) => s + v, 0);
    const bTotal = [...(cooccurrence.get(b)?.values() || [])].reduce((s, v) => s + v, 0);
    return bTotal - aTotal;
  });

  for (const gs of gtBySize) {
    let bestHs = "";
    let bestCount = 0;
    for (const [hs, count] of cooccurrence.get(gs)!) {
      if (!usedHy.has(hs) && count > bestCount) {
        bestCount = count;
        bestHs = hs;
      }
    }
    if (bestHs) {
      mapping.set(gs, bestHs);
      usedHy.add(bestHs);
    }
  }

  // Count errors
  let totalSpeechFrames = 0;
  let missed = 0;
  let falseAlarm = 0;
  let confusion = 0;

  for (let f = 0; f < totalFrames; f++) {
    const gt = gtFrames[f];
    const hy = hyFrames[f];

    if (gt !== null) {
      totalSpeechFrames++;
      if (hy === null) {
        missed++;
      } else if (mapping.get(gt) !== hy) {
        confusion++;
      }
    } else if (hy !== null) {
      falseAlarm++;
    }
  }

  const totalSpeechMs = totalSpeechFrames * RESOLUTION_MS;
  return {
    totalSpeechMs,
    missedMs: missed * RESOLUTION_MS,
    falseAlarmMs: falseAlarm * RESOLUTION_MS,
    confusionMs: confusion * RESOLUTION_MS,
    der: totalSpeechFrames > 0
      ? (missed + falseAlarm + confusion) / totalSpeechFrames
      : 0,
  };
}

// --- Worker Runner ---
function runDiarization(
  samples: Float32Array,
  clusteringThreshold: number
): Promise<WorkerSegment[]> {
  return new Promise((resolve, reject) => {
    const workerPath = fileURLToPath(
      new URL("./diarize-bench-worker-shim.mjs", import.meta.url)
    );

    const worker = new Worker(workerPath, {
      workerData: { modelsDir: MODELS_DIR, clusteringThreshold },
    });

    worker.on("message", (msg: any) => {
      if (msg.type === "ready") {
        // Send full audio for processing
        worker.postMessage(
          { type: "diarize", jobId: 0, samples },
          [samples.buffer as ArrayBuffer]
        );
      } else if (msg.type === "init-error") {
        reject(new Error(`Worker init: ${msg.message}`));
        worker.terminate();
      } else if (msg.type === "result") {
        resolve(msg.segments);
        worker.postMessage({ type: "shutdown" });
        worker.terminate();
      } else if (msg.type === "error") {
        reject(new Error(`Worker: ${msg.message}`));
        worker.terminate();
      }
    });

    worker.on("error", (err) => {
      reject(err);
      worker.terminate();
    });

    // Timeout after 60s
    setTimeout(() => {
      reject(new Error("Worker timed out"));
      worker.terminate();
    }, 60_000);
  });
}

// --- Main ---
async function main() {
  const args = process.argv.slice(2);
  const doSweep = args.includes("--sweep");
  const wavPath = args.find((a) => a.endsWith(".wav")) || DEFAULT_WAV;
  const rttmPath = args.find((a) => a.endsWith(".rttm")) || DEFAULT_RTTM;

  if (!fs.existsSync(wavPath)) {
    console.error(`WAV file not found: ${wavPath}`);
    console.error("Run: bash fixtures/create-fixture.sh");
    process.exit(1);
  }
  if (!fs.existsSync(rttmPath)) {
    console.error(`RTTM file not found: ${rttmPath}`);
    process.exit(1);
  }

  console.log(`Loading: ${path.basename(wavPath)}`);
  const samples = loadWavAsFloat32(wavPath);
  const durationSec = samples.length / SAMPLE_RATE;
  console.log(`Duration: ${durationSec.toFixed(1)}s (${samples.length} samples)`);

  const groundTruth = parseRttm(rttmPath);
  console.log(`Ground truth: ${groundTruth.length} segments, ${[...new Set(groundTruth.map((s) => s.speaker))].length} speakers`);
  console.log("");

  if (doSweep) {
    // Parameter sweep
    const thresholds = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
    console.log("Threshold │ Speakers │   DER   │ Missed │ FalseAlarm │ Confusion");
    console.log("──────────┼──────────┼─────────┼────────┼────────────┼──────────");

    for (const threshold of thresholds) {
      try {
        // Need fresh copy of samples since buffer is transferred
        const samplesCopy = new Float32Array(samples);
        const segments = await runDiarization(samplesCopy, threshold);

        const hySegments: Segment[] = segments.map((s) => ({
          start: s.start,
          end: s.end,
          speaker: String(s.speaker),
        }));
        const nSpeakers = new Set(hySegments.map((s) => s.speaker)).size;
        const der = computeDER(groundTruth, hySegments, durationSec);

        console.log(
          `   ${threshold.toFixed(1)}    │    ${String(nSpeakers).padStart(2)}    │ ${(der.der * 100).toFixed(1).padStart(5)}%  │ ${(der.missedMs / der.totalSpeechMs * 100).toFixed(1).padStart(5)}% │    ${(der.falseAlarmMs / der.totalSpeechMs * 100).toFixed(1).padStart(5)}%   │  ${(der.confusionMs / der.totalSpeechMs * 100).toFixed(1).padStart(5)}%`
        );
      } catch (err: any) {
        console.log(`   ${threshold.toFixed(1)}    │  ERROR   │ ${err.message}`);
      }
    }
  } else {
    // Single run with default threshold
    const threshold = 0.5;
    console.log(`Running diarization (clustering threshold: ${threshold})...`);

    const segments = await runDiarization(new Float32Array(samples), threshold);

    const hySegments: Segment[] = segments.map((s) => ({
      start: s.start,
      end: s.end,
      speaker: String(s.speaker),
    }));

    console.log(`\nOutput: ${segments.length} segments, ${new Set(hySegments.map((s) => s.speaker)).size} speakers detected`);
    console.log("");

    // Print segments side by side
    console.log("Ground Truth                        │ Hypothesis");
    console.log("────────────────────────────────────┼────────────────────────────────────");
    const maxLen = Math.max(groundTruth.length, hySegments.length);
    for (let i = 0; i < maxLen; i++) {
      const gt = groundTruth[i];
      const hy = hySegments[i];
      const gtStr = gt
        ? `${gt.start.toFixed(1).padStart(5)}s - ${gt.end.toFixed(1).padStart(5)}s  ${gt.speaker.padEnd(6)}`
        : "".padEnd(36);
      const hyStr = hy
        ? `${hy.start.toFixed(1).padStart(5)}s - ${hy.end.toFixed(1).padStart(5)}s  spk${hy.speaker.padEnd(3)}`
        : "";
      console.log(`${gtStr}│ ${hyStr}`);
    }

    const der = computeDER(groundTruth, hySegments, durationSec);
    console.log("");
    console.log("─── DER Results ───");
    console.log(`Total speech:  ${(der.totalSpeechMs / 1000).toFixed(1)}s`);
    console.log(`Missed:        ${(der.missedMs / 1000).toFixed(1)}s (${(der.missedMs / der.totalSpeechMs * 100).toFixed(1)}%)`);
    console.log(`False alarm:   ${(der.falseAlarmMs / 1000).toFixed(1)}s (${(der.falseAlarmMs / der.totalSpeechMs * 100).toFixed(1)}%)`);
    console.log(`Confusion:     ${(der.confusionMs / 1000).toFixed(1)}s (${(der.confusionMs / der.totalSpeechMs * 100).toFixed(1)}%)`);
    console.log(`DER:           ${(der.der * 100).toFixed(1)}%`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
