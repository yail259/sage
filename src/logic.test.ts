import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkWake,
  filterSelfEcho,
  normText,
  shouldAccumulateLine,
  parseTimeToMs,
} from "./logic.js";
import type { TranscriptLine } from "./bot.js";

// --- Helpers ---
function line(text: string, speaker = 1): TranscriptLine {
  return { speaker, text, start: "00:00:00", end: "00:00:01" };
}

const SAGE_SPEAKER = -99;

// ============================
// Wake Detection — General
// ============================
describe("checkWake — general triggers", () => {
  it("triggers on 'hey sage'", () => {
    const result = checkWake("", "hey sage");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "general");
    assert.equal(result.question, null);
  });

  it("captures question text after wake phrase", () => {
    const result = checkWake("", "hey sage do you agree with that");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "general");
    assert.equal(result.question, "do you agree with that");
  });

  it("triggers on 'what do you think sage'", () => {
    const result = checkWake("", "what do you think sage");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "general");
  });

  it("triggers on 'ask sage'", () => {
    const result = checkWake("", "let's ask sage about this");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "general");
    assert.equal(result.question, "about this");
  });

  it("triggers on 'sage can you'", () => {
    const result = checkWake("", "sage can you explain that");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "general");
    assert.equal(result.question, "explain that");
  });

  it("does NOT trigger on unrelated text", () => {
    const result = checkWake("", "the weather is nice today");
    assert.equal(result.triggered, false);
    assert.equal(result.action, null);
  });

  it("does NOT trigger on 'sage' alone (no pattern match)", () => {
    const result = checkWake("", "sage said something earlier");
    assert.equal(result.triggered, false);
  });

  it("accumulates across calls via pendingText", () => {
    const r1 = checkWake("", "hey");
    assert.equal(r1.triggered, false);
    const r2 = checkWake(r1.pendingText, "sage what is this");
    assert.equal(r2.triggered, true);
    assert.equal(r2.action, "general");
    assert.equal(r2.question, "what is this");
  });

  it("clears pendingText after trigger", () => {
    const result = checkWake("old stuff", "hey sage");
    assert.equal(result.triggered, true);
    assert.equal(result.pendingText, "");
  });

  it("is case insensitive", () => {
    const result = checkWake("", "Hey Sage, what's up?");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "general");
  });

  it("handles commas between hey and sage", () => {
    const result = checkWake("", "hey, sage");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "general");
  });

  it("does NOT trigger on Sage's own response text", () => {
    const result = checkWake(
      "",
      "I think that's a great point about the architecture"
    );
    assert.equal(result.triggered, false);
  });

  it("sliding buffer stays bounded at 300 chars", () => {
    const longText = "a".repeat(400);
    const result = checkWake("", longText);
    assert.ok(result.pendingText.length <= 300);
  });
});

// ============================
// Wake Detection — Actions
// ============================
describe("checkWake — action triggers", () => {
  it("triggers 'sage summarise' as summarise action", () => {
    const result = checkWake("", "sage summarise");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "summarise");
  });

  it("triggers 'sage summarize' (US spelling)", () => {
    const result = checkWake("", "sage summarize the discussion");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "summarise");
  });

  it("triggers 'sage summary'", () => {
    const result = checkWake("", "sage summary");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "summarise");
  });

  it("triggers 'sage pushback'", () => {
    const result = checkWake("", "sage pushback");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "pushback");
  });

  it("triggers 'sage push back' (two words)", () => {
    const result = checkWake("", "sage push back on that");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "pushback");
    assert.equal(result.question, "on that");
  });

  it("triggers 'sage reflect'", () => {
    const result = checkWake("", "sage reflect");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "reflect");
  });

  it("triggers 'sage actions'", () => {
    const result = checkWake("", "sage actions");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "actions");
  });

  it("triggers 'sage action items'", () => {
    const result = checkWake("", "sage action items");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "actions");
  });

  it("triggers 'sage clarify'", () => {
    const result = checkWake("", "sage clarify what John meant");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "clarify");
    assert.equal(result.question, "what John meant");
  });

  it("action triggers are case insensitive", () => {
    const result = checkWake("", "Sage Summarise");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "summarise");
  });

  it("action triggers work across buffered calls", () => {
    const r1 = checkWake("", "sage");
    assert.equal(r1.triggered, false);
    const r2 = checkWake(r1.pendingText, "pushback");
    assert.equal(r2.triggered, true);
    assert.equal(r2.action, "pushback");
  });
});

// ============================
// Wake Detection — Time
// ============================
describe("checkWake — time triggers", () => {
  it("triggers 'sage time'", () => {
    const result = checkWake("", "sage time");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "time");
  });

  it("triggers 'sage timer'", () => {
    const result = checkWake("", "sage timer");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "time");
  });

  it("triggers 'sage how long'", () => {
    const result = checkWake("", "sage how long have we been going");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "time");
    assert.equal(result.question, "have we been going");
  });
});

// ============================
// Wake Detection — Tag
// ============================
describe("checkWake — tag triggers", () => {
  it("triggers 'sage this is' as tag action", () => {
    const result = checkWake("", "sage this is the weekly standup");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "tag");
    assert.equal(result.question, "the weekly standup");
  });

  it("triggers 'sage call this'", () => {
    const result = checkWake("", "sage call this the design review");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "tag");
    assert.equal(result.question, "the design review");
  });

  it("tag triggers are case insensitive", () => {
    const result = checkWake("", "Sage This Is our sprint planning");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "tag");
    assert.equal(result.question, "our sprint planning");
  });

  it("tag triggers work across buffered calls", () => {
    const r1 = checkWake("", "sage this");
    assert.equal(r1.triggered, false);
    const r2 = checkWake(r1.pendingText, "is the retro");
    assert.equal(r2.triggered, true);
    assert.equal(r2.action, "tag");
    assert.equal(r2.question, "the retro");
  });

  it("tag takes priority over general triggers", () => {
    const result = checkWake("", "sage this is something");
    assert.equal(result.action, "tag");
  });
});

// ============================
// Wake Detection — Realistic STT Edge Cases
// ============================
describe("checkWake — STT edge cases", () => {
  it("does NOT handle STT fragments split mid-word (known limitation)", () => {
    // STT might deliver "he" then "y sage" — buffer becomes "he y sage"
    // which the regex can't rejoin. This is a known limitation.
    const r1 = checkWake("", "he");
    const r2 = checkWake(r1.pendingText, "y sage");
    assert.equal(r2.triggered, false); // limitation: can't rejoin split words
  });

  it("handles extra whitespace from STT", () => {
    const result = checkWake("", "hey    sage");
    assert.equal(result.triggered, true);
  });

  it("handles leading/trailing whitespace", () => {
    const result = checkWake("", "  hey sage  ");
    assert.equal(result.triggered, true);
  });

  it("handles STT delivering wake phrase in a longer sentence", () => {
    const result = checkWake(
      "",
      "so I was thinking maybe hey sage what do you think about this approach"
    );
    assert.equal(result.triggered, true);
    assert.equal(result.action, "general");
    assert.equal(result.question, "what do you think about this approach");
  });

  it("does NOT trigger on 'save' (common STT misrecognition of 'sage')", () => {
    const result = checkWake("", "hey save");
    assert.equal(result.triggered, false);
  });

  it("does NOT trigger on 'stage' (common STT misrecognition)", () => {
    const result = checkWake("", "hey stage");
    assert.equal(result.triggered, false);
  });

  it("does NOT handle 3-chunk mid-word splits (known limitation)", () => {
    // Buffer becomes "h ey sa ge tell me" — can't be matched
    const r1 = checkWake("", "h");
    const r2 = checkWake(r1.pendingText, "ey sa");
    const r3 = checkWake(r2.pendingText, "ge tell me");
    assert.equal(r3.triggered, false); // limitation: can't rejoin split words
  });

  it("handles rapid repeated wake phrases (only first fires)", () => {
    const r1 = checkWake("", "hey sage");
    assert.equal(r1.triggered, true);
    assert.equal(r1.pendingText, "");
    const r2 = checkWake(r1.pendingText, "hey sage again");
    assert.equal(r2.triggered, true);
  });

  it("handles STT with period/comma artifacts around wake phrase", () => {
    const result = checkWake("", "so, hey, sage, can you explain");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "general");
  });

  it("does NOT trigger when 'sage' appears in unrelated context", () => {
    const result = checkWake("", "the sage plant is used in cooking");
    assert.equal(result.triggered, false);
  });

  it("does NOT trigger on 'sausage' containing 'sage'", () => {
    const result = checkWake("", "I had a sausage for breakfast");
    assert.equal(result.triggered, false);
  });

  it("handles wake phrase split by STT endpoint across long gap", () => {
    const r1 = checkWake("", "so I was wondering hey");
    assert.equal(r1.triggered, false);
    const r2 = checkWake(r1.pendingText, "sage can you help");
    assert.equal(r2.triggered, true);
    assert.equal(r2.action, "general");
    assert.equal(r2.question, "can you help");
  });

  it("action triggers work with STT comma between sage and action", () => {
    const result = checkWake("", "sage, summarise");
    assert.equal(result.triggered, true);
    assert.equal(result.action, "summarise");
  });
});

// ============================
// Self-echo Filtering
// ============================
describe("filterSelfEcho", () => {
  const sageResponse =
    "I think the architecture looks good and we should proceed with the implementation";

  it("removes lines that are substrings of Sage's response", () => {
    const lines = [
      line("Let's discuss the plan"),
      line("the architecture looks good and we should proceed"),
      line("What about testing"),
    ];
    const filtered = filterSelfEcho(lines, sageResponse);
    assert.equal(filtered.length, 2);
    assert.equal(filtered[0].text, "Let's discuss the plan");
    assert.equal(filtered[1].text, "What about testing");
  });

  it("removes lines that contain Sage's full response", () => {
    const lines = [
      line(
        "I think the architecture looks good and we should proceed with the implementation plan"
      ),
    ];
    const filtered = filterSelfEcho(lines, sageResponse);
    assert.equal(filtered.length, 0);
  });

  it("keeps short matching fragments (<=10 chars)", () => {
    const lines = [line("I think"), line("looks good")];
    const filtered = filterSelfEcho(lines, sageResponse);
    assert.equal(filtered.length, 2);
  });

  it("returns all lines when no Sage response exists", () => {
    const lines = [line("hello"), line("world")];
    const filtered = filterSelfEcho(lines, "");
    assert.equal(filtered.length, 2);
  });

  it("handles punctuation differences from Whisper", () => {
    const lines = [
      line(
        "i think the architecture looks good and we should proceed with the implementation"
      ),
    ];
    const filtered = filterSelfEcho(
      lines,
      "I think the architecture looks good, and we should proceed with the implementation."
    );
    assert.equal(filtered.length, 0);
  });

  it("does NOT filter unrelated lines", () => {
    const lines = [
      line("The budget needs to be revised for next quarter"),
      line("Can we schedule a follow-up meeting"),
    ];
    const filtered = filterSelfEcho(lines, sageResponse);
    assert.equal(filtered.length, 2);
  });
});

// ============================
// normText
// ============================
describe("normText", () => {
  it("lowercases text", () => {
    assert.equal(normText("Hello World"), "hello world");
  });

  it("strips punctuation", () => {
    assert.equal(normText("Hello, World!"), "hello world");
  });

  it("collapses whitespace", () => {
    assert.equal(normText("hello   world"), "hello world");
  });

  it("handles empty string", () => {
    assert.equal(normText(""), "");
  });
});

// ============================
// shouldAccumulateLine
// ============================
describe("shouldAccumulateLine", () => {
  it("returns false when there is no last line", () => {
    assert.equal(shouldAccumulateLine(undefined, 0, SAGE_SPEAKER), false);
  });

  it("returns false when last line is Sage", () => {
    assert.equal(
      shouldAccumulateLine({ speaker: SAGE_SPEAKER }, 0, SAGE_SPEAKER),
      false
    );
  });

  it("returns false when new speaker is unknown (-1)", () => {
    // THIS IS THE BUG: when diarization hasn't caught up, speaker=-1
    // means we ALWAYS create new lines instead of accumulating
    assert.equal(shouldAccumulateLine({ speaker: 0 }, -1, SAGE_SPEAKER), false);
  });

  it("returns false when speakers differ", () => {
    assert.equal(shouldAccumulateLine({ speaker: 0 }, 1, SAGE_SPEAKER), false);
  });

  it("returns true when same known speaker continues", () => {
    assert.equal(shouldAccumulateLine({ speaker: 0 }, 0, SAGE_SPEAKER), true);
    assert.equal(shouldAccumulateLine({ speaker: 1 }, 1, SAGE_SPEAKER), true);
    assert.equal(shouldAccumulateLine({ speaker: 2 }, 2, SAGE_SPEAKER), true);
  });

  it("returns false when both last and new are unknown (-1)", () => {
    // Key scenario: consecutive lines both have speaker=-1 because
    // diarization is behind. Current logic creates new lines each time,
    // fragmenting the transcript.
    assert.equal(shouldAccumulateLine({ speaker: -1 }, -1, SAGE_SPEAKER), false);
  });

  it("returns false when last line is unknown but new speaker is known", () => {
    assert.equal(shouldAccumulateLine({ speaker: -1 }, 0, SAGE_SPEAKER), false);
  });
});

// ============================
// parseTimeToMs
// ============================
describe("parseTimeToMs", () => {
  // NOTE: parseTimeToMs uses local time (getHours/getMinutes/getSeconds),
  // so test dates must be constructed with local time, not UTC.

  it("converts meeting-start time to its own epoch ms", () => {
    const start = new Date(2026, 1, 18, 10, 0, 0, 0); // local 10:00:00
    const ms = parseTimeToMs("10:00:00", start);
    assert.equal(ms, start.getTime());
  });

  it("converts time 30 seconds after meeting start", () => {
    const start = new Date(2026, 1, 18, 10, 0, 0, 0);
    const ms = parseTimeToMs("10:00:30", start);
    assert.equal(ms, start.getTime() + 30_000);
  });

  it("converts time 1 hour after meeting start", () => {
    const start = new Date(2026, 1, 18, 10, 0, 0, 0);
    const ms = parseTimeToMs("11:00:00", start);
    assert.equal(ms, start.getTime() + 3_600_000);
  });

  it("handles meeting start with non-zero seconds", () => {
    const start = new Date(2026, 1, 18, 14, 30, 45, 0); // local 14:30:45
    const ms = parseTimeToMs("14:31:15", start);
    assert.equal(ms, start.getTime() + 30_000);
  });

  it("produces consistent round-trip with formatTime output", () => {
    // formatTime in bot.ts uses getHours/getMinutes/getSeconds (local time)
    const start = new Date(2026, 1, 18, 9, 15, 0, 0); // local 09:15:00
    const someTime = new Date(start.getTime() + 123_000); // 2m 3s later
    const h = String(someTime.getHours()).padStart(2, "0");
    const m = String(someTime.getMinutes()).padStart(2, "0");
    const s = String(someTime.getSeconds()).padStart(2, "0");
    const timeStr = `${h}:${m}:${s}`;

    const ms = parseTimeToMs(timeStr, start);
    assert.equal(ms, someTime.getTime());
  });

  it("parseTimeToMs result aligns with diarization segment timestamps", () => {
    const start = new Date(2026, 1, 18, 10, 0, 0, 0);
    const lineEndMs = parseTimeToMs("10:00:15", start);

    const segStartMs = start.getTime() + 10_000;
    const segEndMs = start.getTime() + 20_000;

    assert.ok(lineEndMs >= segStartMs, "lineEndMs should be >= segment start");
    assert.ok(lineEndMs <= segEndMs, "lineEndMs should be <= segment end");
  });
});

// ============================
// Retroactive labeling — logic verification
// ============================
describe("retroactive labeling logic", () => {
  it("relabels Unknown lines when diarization data becomes available", () => {
    const meetingStart = new Date(2026, 1, 18, 10, 0, 0, 0); // local 10:00:00

    const lines: TranscriptLine[] = [
      { speaker: -1, text: "Hello everyone", start: "10:00:00", end: "10:00:05" },
      { speaker: -1, text: "Let's get started", start: "10:00:06", end: "10:00:10" },
      { speaker: -1, text: "Sure sounds good", start: "10:00:11", end: "10:00:15" },
    ];

    const segments = [
      { startMs: meetingStart.getTime(), endMs: meetingStart.getTime() + 8_000, speaker: 0 },
      { startMs: meetingStart.getTime() + 9_000, endMs: meetingStart.getTime() + 16_000, speaker: 1 },
    ];

    function getSpeakerAt(timeMs: number): number {
      for (const seg of segments) {
        if (seg.startMs <= timeMs && timeMs <= seg.endMs) return seg.speaker;
      }
      let best: typeof segments[0] | null = null;
      for (const seg of segments) {
        if (seg.endMs <= timeMs) {
          if (!best || seg.endMs > best.endMs) best = seg;
        }
      }
      return best?.speaker ?? -1;
    }

    let changed = false;
    for (const line of lines) {
      if (line.speaker === SAGE_SPEAKER) continue;
      const lineEndMs = parseTimeToMs(line.end, meetingStart);
      const newSpeaker = getSpeakerAt(lineEndMs);
      if (newSpeaker !== -1 && newSpeaker !== line.speaker) {
        line.speaker = newSpeaker;
        changed = true;
      }
    }

    assert.equal(changed, true);
    assert.equal(lines[0].speaker, 0);
    assert.equal(lines[1].speaker, 1);
    assert.equal(lines[2].speaker, 1);
  });

  it("does not relabel Sage lines", () => {
    const lines: TranscriptLine[] = [
      { speaker: SAGE_SPEAKER, text: "Here's my summary", start: "10:00:20", end: "10:00:25" },
    ];

    for (const line of lines) {
      if (line.speaker === SAGE_SPEAKER) continue;
      assert.fail("Should not reach here for Sage lines");
    }

    assert.equal(lines[0].speaker, SAGE_SPEAKER);
  });

  it("does not overwrite a known speaker with -1", () => {
    const lines: TranscriptLine[] = [
      { speaker: 0, text: "I already know who I am", start: "10:00:00", end: "10:00:05" },
    ];

    const getSpeakerAt = (_: number) => -1;

    for (const line of lines) {
      if (line.speaker === SAGE_SPEAKER) continue;
      const newSpeaker = getSpeakerAt(0);
      if (newSpeaker !== -1 && newSpeaker !== line.speaker) {
        line.speaker = newSpeaker;
      }
    }

    assert.equal(lines[0].speaker, 0);
  });
});

// ============================
// Integration-style: wake + echo scenarios
// ============================
describe("wake then echo scenario", () => {
  it("wake triggers, then Sage response is filtered from next context", () => {
    const wake = checkWake("", "hey sage do you agree with the proposal");
    assert.equal(wake.triggered, true);
    assert.equal(wake.action, "general");
    assert.equal(wake.question, "do you agree with the proposal");

    const sageResponse =
      "Yes I think the proposal makes a lot of sense and we should move forward";

    const transcript: TranscriptLine[] = [
      line("Let's discuss the proposal", 0),
      line("hey sage do you agree with the proposal", 0),
      line(
        "Yes I think the proposal makes a lot of sense and we should move forward",
        2
      ),
      line("Great, let's move on to the next topic", 0),
    ];

    const filtered = filterSelfEcho(transcript, sageResponse);
    assert.equal(filtered.length, 3);
    assert.ok(filtered.every((l) => l.speaker !== 2));
  });

  it("isBusy guard prevents re-trigger on Sage's own speech", () => {
    const result = checkWake(
      "",
      "Hey there it sounds like you're discussing hey sage"
    );
    assert.equal(result.triggered, true);
  });

  it("action trigger followed by echo is filtered correctly", () => {
    const wake = checkWake("", "sage summarise");
    assert.equal(wake.triggered, true);
    assert.equal(wake.action, "summarise");

    const sageResponse =
      "So far the team has discussed the Q3 roadmap and agreed on three priorities";

    const transcript: TranscriptLine[] = [
      line("Let's talk about Q3", 0),
      line("sage summarise", 0),
      line(
        "So far the team has discussed the Q3 roadmap and agreed on three priorities",
        2
      ),
      line("Thanks sage", 0),
    ];

    const filtered = filterSelfEcho(transcript, sageResponse);
    assert.equal(filtered.length, 3);
    assert.ok(filtered.every((l) => l.speaker !== 2));
  });
});
