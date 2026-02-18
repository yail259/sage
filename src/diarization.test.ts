import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DiarizationCoordinator } from "./diarization.js";

describe("DiarizationCoordinator", () => {
  it("start() rejects cleanly when worker fails to load (no unhandled errors)", async () => {
    const coord = new DiarizationCoordinator();
    // Prevent unhandled 'error' event from crashing the test
    coord.on("error", () => {});

    await assert.rejects(
      () => coord.start("/nonexistent/models/dir", Date.now()),
      // The worker will fail — either the .ts loader isn't available
      // or the models don't exist. Either way start() must reject.
    );

    // Coordinator should be safe to use after failure
    assert.equal(coord.getSpeakerAt(Date.now()), -1);
    coord.stop(); // should not throw
  });

  it("getSpeakerAt returns -1 when no diarization data exists", () => {
    const coord = new DiarizationCoordinator();
    assert.equal(coord.getSpeakerAt(Date.now()), -1);
  });

  it("getSpeakerAt finds exact match in latestSegments", () => {
    const coord = new DiarizationCoordinator();
    coord.latestSegments = [
      { startMs: 1000, endMs: 5000, speaker: 0 },
      { startMs: 5000, endMs: 9000, speaker: 1 },
    ];
    assert.equal(coord.getSpeakerAt(3000), 0);
    assert.equal(coord.getSpeakerAt(7000), 1);
  });

  it("getSpeakerAt falls back to nearest preceding segment", () => {
    const coord = new DiarizationCoordinator();
    coord.latestSegments = [
      { startMs: 1000, endMs: 3000, speaker: 0 },
      { startMs: 5000, endMs: 7000, speaker: 1 },
    ];
    // In the gap between segments, use the most recent preceding speaker
    assert.equal(coord.getSpeakerAt(4000), 0);
    // After all segments, use the last speaker
    assert.equal(coord.getSpeakerAt(9000), 1);
  });

  it("getSpeakerAt returns -1 when time precedes all segments", () => {
    const coord = new DiarizationCoordinator();
    coord.latestSegments = [
      { startMs: 5000, endMs: 9000, speaker: 0 },
    ];
    assert.equal(coord.getSpeakerAt(1000), -1);
  });

  it("pushAudio does not throw", () => {
    const coord = new DiarizationCoordinator();
    const samples = new Float32Array(1600); // 100ms of audio
    coord.pushAudio(samples); // should not throw
  });

  it("stop() is idempotent", () => {
    const coord = new DiarizationCoordinator();
    coord.stop();
    coord.stop(); // second call should not throw
  });
});
