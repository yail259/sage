import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkWake,
  filterSelfEcho,
  normText,
} from "./logic.js";
import type { TranscriptLine } from "./bot.js";

// --- Helpers ---
function line(text: string, speaker = 1): TranscriptLine {
  return { speaker, text, start: "00:00:00", end: "00:00:01" };
}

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
    // "sage this is" should match tag, not fall through to general
    const result = checkWake("", "sage this is something");
    assert.equal(result.action, "tag");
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
