import { parentPort, workerData } from 'worker_threads';
import sherpa_onnx from 'sherpa-onnx-node';
import path from 'path';

const { modelsDir } = workerData as { modelsDir: string };

let diarization: InstanceType<typeof sherpa_onnx.OfflineSpeakerDiarization>;
let extractor: InstanceType<typeof sherpa_onnx.SpeakerEmbeddingExtractor>;
let manager: InstanceType<typeof sherpa_onnx.SpeakerEmbeddingManager>;
let nextGlobalSpeaker = 0;

// --- Initialize models (wrapped so failures are reported, not silent) ---
try {
  const segmentationModel = path.join(
    modelsDir,
    'sherpa-onnx-pyannote-segmentation-3-0',
    'model.onnx'
  );
  const embeddingModel = path.join(
    modelsDir,
    '3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx'
  );

  diarization = new sherpa_onnx.OfflineSpeakerDiarization({
    segmentation: {
      pyannote: { model: segmentationModel },
      numThreads: 2,
      debug: 0,
    },
    embedding: {
      model: embeddingModel,
      numThreads: 1,
      debug: 0,
    },
    clustering: {
      threshold: 0.5,
    },
    minDurationOn: 0.3,
    minDurationOff: 0.5,
  });

  extractor = new sherpa_onnx.SpeakerEmbeddingExtractor({
    model: embeddingModel,
    numThreads: 1,
    debug: 0,
  });

  manager = new sherpa_onnx.SpeakerEmbeddingManager(extractor.dim);
} catch (err: any) {
  parentPort!.postMessage({
    type: 'init-error',
    message: err.message || String(err),
  });
  process.exit(1);
}

// --- Signal ready ---
parentPort!.postMessage({
  type: 'ready',
  sampleRate: diarization.sampleRate,
  embeddingDim: extractor.dim,
});

// --- Message handler ---
parentPort!.on('message', (msg: any) => {
  if (msg.type === 'shutdown') {
    process.exit(0);
  }

  if (msg.type === 'diarize') {
    const { jobId, samples } = msg as { jobId: number; samples: Float32Array };
    try {
      const segments = diarization.process(samples);

      if (segments.length === 0) {
        parentPort!.postMessage({ type: 'result', jobId, segments: [] });
        return;
      }

      // Group segments by run-local speaker ID
      const speakerSegments = new Map<number, typeof segments>();
      for (const seg of segments) {
        const list = speakerSegments.get(seg.speaker) || [];
        list.push(seg);
        speakerSegments.set(seg.speaker, list);
      }

      // Map run-local speaker IDs to global IDs via embedding comparison
      const localToGlobal = new Map<number, number>();

      for (const [localId, segs] of speakerSegments) {
        // Find the longest segment for this speaker (best embedding quality)
        let longestSeg = segs[0];
        for (const seg of segs) {
          if (seg.end - seg.start > longestSeg.end - longestSeg.start) {
            longestSeg = seg;
          }
        }

        // Extract audio slice for the longest segment
        const startSample = Math.floor(longestSeg.start * 16000);
        const endSample = Math.min(
          Math.ceil(longestSeg.end * 16000),
          samples.length
        );
        if (endSample <= startSample) {
          localToGlobal.set(localId, -1);
          continue;
        }
        const slice = samples.slice(startSample, endSample);

        // Compute speaker embedding
        const stream = extractor.createStream();
        stream.acceptWaveform({ samples: slice, sampleRate: 16000 });
        stream.inputFinished();

        if (!extractor.isReady(stream)) {
          localToGlobal.set(localId, -1);
          continue;
        }

        const embedding = extractor.compute(stream);

        // Search for existing speaker match
        const matchName = manager.search({ v: embedding, threshold: 0.6 });

        if (matchName && matchName.length > 0) {
          localToGlobal.set(localId, parseInt(matchName, 10));
        } else {
          // New speaker — register with global ID
          const globalId = nextGlobalSpeaker++;
          manager.add({ name: String(globalId), v: embedding });
          localToGlobal.set(localId, globalId);
        }
      }

      // Map all segments to global speaker IDs
      const mappedSegments = segments.map((seg: any) => ({
        start: seg.start,
        end: seg.end,
        speaker: localToGlobal.get(seg.speaker) ?? -1,
      }));

      parentPort!.postMessage({ type: 'result', jobId, segments: mappedSegments });
    } catch (err: any) {
      parentPort!.postMessage({
        type: 'error',
        jobId,
        message: err.message || String(err),
      });
    }
  }
});
