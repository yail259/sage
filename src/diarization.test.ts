import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DiarizationCoordinator, AudioRingBuffer } from "./diarization.js";

// ============================
// AudioRingBuffer
// ============================
describe("AudioRingBuffer", () => {
  it("snapshot returns empty for a fresh buffer", () => {
    const buf = new AudioRingBuffer(100);
    const { samples, sampleCount, totalWritten } = buf.snapshot();
    assert.equal(sampleCount, 0);
    assert.equal(totalWritten, 0);
    assert.equal(samples.length, 0);
  });

  it("push + snapshot returns exact data when under capacity", () => {
    const buf = new AudioRingBuffer(100);
    const data = new Float32Array([1, 2, 3, 4, 5]);
    buf.push(data);

    const { samples, sampleCount, totalWritten } = buf.snapshot();
    assert.equal(sampleCount, 5);
    assert.equal(totalWritten, 5);
    assert.deepEqual([...samples], [1, 2, 3, 4, 5]);
  });

  it("multiple pushes accumulate correctly", () => {
    const buf = new AudioRingBuffer(100);
    buf.push(new Float32Array([1, 2, 3]));
    buf.push(new Float32Array([4, 5]));

    const { samples, sampleCount, totalWritten } = buf.snapshot();
    assert.equal(sampleCount, 5);
    assert.equal(totalWritten, 5);
    assert.deepEqual([...samples], [1, 2, 3, 4, 5]);
  });

  it("wraps around correctly when exceeding capacity", () => {
    const buf = new AudioRingBuffer(4);
    buf.push(new Float32Array([1, 2, 3, 4])); // fills buffer
    buf.push(new Float32Array([5, 6])); // overwrites [1, 2]

    const { samples, sampleCount, totalWritten } = buf.snapshot();
    assert.equal(sampleCount, 4); // capacity-limited
    assert.equal(totalWritten, 6); // total samples ever written
    assert.deepEqual([...samples], [3, 4, 5, 6]);
  });

  it("wraps around multiple times correctly", () => {
    const buf = new AudioRingBuffer(3);
    buf.push(new Float32Array([1, 2, 3]));
    buf.push(new Float32Array([4, 5, 6]));
    buf.push(new Float32Array([7, 8]));

    const { samples, sampleCount, totalWritten } = buf.snapshot();
    assert.equal(sampleCount, 3);
    assert.equal(totalWritten, 8);
    assert.deepEqual([...samples], [6, 7, 8]);
  });

  it("snapshot is a copy, not a reference to internal buffer", () => {
    const buf = new AudioRingBuffer(10);
    buf.push(new Float32Array([1, 2, 3]));
    const snap1 = buf.snapshot();
    buf.push(new Float32Array([4, 5]));
    const snap2 = buf.snapshot();

    // snap1 should not be mutated by the second push
    assert.equal(snap1.sampleCount, 3);
    assert.deepEqual([...snap1.samples], [1, 2, 3]);
    assert.equal(snap2.sampleCount, 5);
    assert.deepEqual([...snap2.samples], [1, 2, 3, 4, 5]);
  });

  it("handles push of exactly capacity size", () => {
    const buf = new AudioRingBuffer(3);
    buf.push(new Float32Array([7, 8, 9]));

    const { samples, sampleCount } = buf.snapshot();
    assert.equal(sampleCount, 3);
    assert.deepEqual([...samples], [7, 8, 9]);
  });

  it("handles push larger than capacity", () => {
    const buf = new AudioRingBuffer(3);
    buf.push(new Float32Array([1, 2, 3, 4, 5]));

    const { samples, sampleCount, totalWritten } = buf.snapshot();
    assert.equal(sampleCount, 3); // capacity-limited
    assert.equal(totalWritten, 5);
    // Should contain the last 3 samples written
    assert.deepEqual([...samples], [3, 4, 5]);
  });

  it("totalWritten tracks cumulative count across all pushes", () => {
    const buf = new AudioRingBuffer(5);
    buf.push(new Float32Array([1, 2]));
    buf.push(new Float32Array([3]));
    buf.push(new Float32Array([4, 5, 6, 7]));

    assert.equal(buf.snapshot().totalWritten, 7);
  });
});

// ============================
// DiarizationCoordinator
// ============================
describe("DiarizationCoordinator", () => {
  it("start() rejects cleanly when worker fails to load (no unhandled errors)", async () => {
    const coord = new DiarizationCoordinator();
    coord.on("error", () => {});

    await assert.rejects(
      () => coord.start("/nonexistent/models/dir", Date.now()),
    );

    assert.equal(coord.getSpeakerAt(Date.now()), -1);
    coord.stop();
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

  it("getSpeakerAt matches at exact boundary (inclusive)", () => {
    const coord = new DiarizationCoordinator();
    coord.latestSegments = [
      { startMs: 1000, endMs: 5000, speaker: 0 },
      { startMs: 5000, endMs: 9000, speaker: 1 },
    ];
    // Start boundary
    assert.equal(coord.getSpeakerAt(1000), 0);
    // End boundary
    assert.equal(coord.getSpeakerAt(5000), 0); // first match wins (0's endMs = 5000 contains it)
    assert.equal(coord.getSpeakerAt(9000), 1);
  });

  it("getSpeakerAt falls back to nearest preceding segment", () => {
    const coord = new DiarizationCoordinator();
    coord.latestSegments = [
      { startMs: 1000, endMs: 3000, speaker: 0 },
      { startMs: 5000, endMs: 7000, speaker: 1 },
    ];
    // Gap between segments — fallback to most recent preceding
    assert.equal(coord.getSpeakerAt(4000), 0);
    // After all segments — fallback to last speaker
    assert.equal(coord.getSpeakerAt(9000), 1);
  });

  it("getSpeakerAt returns -1 when time precedes all segments", () => {
    const coord = new DiarizationCoordinator();
    coord.latestSegments = [
      { startMs: 5000, endMs: 9000, speaker: 0 },
    ];
    assert.equal(coord.getSpeakerAt(1000), -1);
  });

  it("getSpeakerAt handles overlapping segments (first match wins)", () => {
    const coord = new DiarizationCoordinator();
    coord.latestSegments = [
      { startMs: 1000, endMs: 5000, speaker: 0 },
      { startMs: 3000, endMs: 7000, speaker: 1 },
    ];
    // At 4000, both segments contain it — first in array wins
    assert.equal(coord.getSpeakerAt(4000), 0);
    // At 6000, only second segment contains it
    assert.equal(coord.getSpeakerAt(6000), 1);
  });

  it("getSpeakerAt handles many small segments with gaps", () => {
    const coord = new DiarizationCoordinator();
    // Simulate rapid speaker turns with gaps
    coord.latestSegments = [
      { startMs: 0, endMs: 1000, speaker: 0 },
      { startMs: 1200, endMs: 2000, speaker: 1 },
      { startMs: 2500, endMs: 3500, speaker: 0 },
      { startMs: 4000, endMs: 5000, speaker: 2 },
    ];
    assert.equal(coord.getSpeakerAt(500), 0);
    assert.equal(coord.getSpeakerAt(1100), 0);   // gap — fallback to preceding
    assert.equal(coord.getSpeakerAt(1500), 1);
    assert.equal(coord.getSpeakerAt(2200), 1);   // gap — fallback to preceding
    assert.equal(coord.getSpeakerAt(3000), 0);
    assert.equal(coord.getSpeakerAt(3800), 0);   // gap — fallback to preceding
    assert.equal(coord.getSpeakerAt(4500), 2);
  });

  it("getSpeakerAt returns -1 for empty segments array", () => {
    const coord = new DiarizationCoordinator();
    coord.latestSegments = [];
    assert.equal(coord.getSpeakerAt(5000), -1);
  });

  it("pushAudio does not throw", () => {
    const coord = new DiarizationCoordinator();
    const samples = new Float32Array(1600);
    coord.pushAudio(samples);
  });

  it("stop() is idempotent", () => {
    const coord = new DiarizationCoordinator();
    coord.stop();
    coord.stop();
  });

  it("stop() clears latestSegments", () => {
    const coord = new DiarizationCoordinator();
    coord.latestSegments = [
      { startMs: 0, endMs: 1000, speaker: 0 },
    ];
    coord.stop();
    assert.equal(coord.latestSegments.length, 0);
  });
});

// ============================
// DiarizationCoordinator — simulated handleResult
// ============================
describe("DiarizationCoordinator — segment timestamp mapping", () => {
  // These tests verify the math that converts worker-relative timestamps
  // (seconds within the audio snapshot) to absolute milliseconds.
  // We simulate what handleResult does by computing the expected values.

  it("maps worker-relative seconds to absolute ms correctly", () => {
    // Simulate: meeting started at T=10000ms, ring buffer has 30s of audio,
    // 48000 total samples written at 16kHz = 3s total audio.
    // Buffer window starts at: meetingStartMs + ((totalWritten - sampleCount) / 16000) * 1000
    const meetingStartMs = 10_000;
    const totalWritten = 48_000; // 3 seconds of total audio
    const sampleCount = 48_000;  // buffer has all 3s

    const bufferWindowStartMs =
      meetingStartMs + ((totalWritten - sampleCount) / 16000) * 1000;
    assert.equal(bufferWindowStartMs, 10_000); // starts at meeting start

    // Worker says speaker 0 from 0.5s to 2.0s within the buffer
    const segment = { start: 0.5, end: 2.0, speaker: 0 };
    const mappedStartMs = bufferWindowStartMs + segment.start * 1000;
    const mappedEndMs = bufferWindowStartMs + segment.end * 1000;

    assert.equal(mappedStartMs, 10_500);
    assert.equal(mappedEndMs, 12_000);
  });

  it("handles buffer window offset when ring buffer wraps", () => {
    // After 60 seconds of audio at 16kHz, ring buffer (30s capacity) has wrapped
    const meetingStartMs = 0;
    const totalWritten = 60 * 16000;  // 960,000 samples
    const sampleCount = 30 * 16000;   // 480,000 (buffer capacity)

    const bufferWindowStartMs =
      meetingStartMs + ((totalWritten - sampleCount) / 16000) * 1000;
    assert.equal(bufferWindowStartMs, 30_000); // buffer covers T=30s to T=60s

    // Worker says speaker 1 from 5.0s to 10.0s within the buffer snapshot
    const segment = { start: 5.0, end: 10.0, speaker: 1 };
    const mappedStartMs = bufferWindowStartMs + segment.start * 1000;
    const mappedEndMs = bufferWindowStartMs + segment.end * 1000;

    assert.equal(mappedStartMs, 35_000); // absolute: 35 seconds into meeting
    assert.equal(mappedEndMs, 40_000);
  });
});
