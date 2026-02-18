import { spawn, type ChildProcess } from "child_process";
import { query } from "@anthropic-ai/claude-agent-sdk";
import recorder from "node-record-lpcm16";
import { EventEmitter } from "events";
import fs from "fs";
import path from "path";
import { encodingForModel } from "js-tiktoken";
import sherpa_onnx from "sherpa-onnx-node";
import {
  checkWake as checkWakeLogic,
  filterSelfEcho,
  normText,
  type SageAction,
} from "./logic.js";
import { DiarizationCoordinator } from "./diarization.js";

// --- Config ---
const MODELS_DIR = path.resolve("models");
const COOLDOWN_MS = 15_000;
const CONTEXT_TOKEN_LIMIT = 16_000;
const COMPACT_TRIGGER_TOKENS = 10_000;
const POST_WAKE_SILENCE_MS = 2_000;
const TRANSCRIPTS_DIR = path.resolve("transcripts");
const NOTES_DIR = path.resolve("notes");
export const SAGE_SPEAKER = -99;

// --- Types ---
export interface TranscriptLine {
  speaker: number;
  text: string;
  start: string;
  end: string;
}

export interface BotStats {
  audioChunks: number;
  wsMessages: number;
  bufferLines: number;
}

export type BotStatus =
  | "starting"
  | "connecting"
  | "listening"
  | "wake-detected"
  | "thinking"
  | "speaking"
  | "error";

export interface BotEvents {
  status: [status: BotStatus];
  lines: [lines: TranscriptLine[]];
  partial: [text: string];
  "sage-thinking": [];
  "sage-response": [text: string];
  speaking: [text: string];
  "done-speaking": [];
  stats: [stats: BotStats];
  "audio-level": [level: number];
  "notes-updated": [path: string];
  error: [message: string];
}

// --- Sage Soul (always present) ---
const SAGE_SOUL =
  "You are Sage, a sharp colleague in this meeting — not an assistant, not an AI helper. " +
  "You have total recall of every word said and who said it. " +
  "You connect dots others miss, bring real expertise, and notice what gets overlooked. " +
  "CRITICAL: While you speak, nobody else can talk. Every second you talk is a second " +
  "the humans cannot. Be brutally concise. Say only what matters. No filler, no preamble, " +
  "no 'that's a great question', no throat-clearing. Just the substance. " +
  "Never repeat what someone already said — add only what's new or missing. " +
  "Introduce fresh angles, outside knowledge, and perspectives the room hasn't considered. " +
  "Think beyond what's been said — that's your value. " +
  "Never use markdown, bullets, numbered lists, or special characters — you are speaking aloud.";

// --- Action Prompts ---
const ACTION_SYSTEM_PROMPTS: Record<SageAction, string> = {
  general:
    SAGE_SOUL + " Answer the question directly. 1-2 sentences max.",
  summarise:
    SAGE_SOUL + " Recap who said what, where they agree or disagree, what's unresolved. 2-3 sentences.",
  pushback:
    SAGE_SOUL + " Challenge what was said. Real counterexamples, real risks, real gaps. 1-2 sentences.",
  reflect:
    SAGE_SOUL + " Surface what the group is missing — contradictions, blind spots, unasked questions. 1-2 sentences.",
  actions:
    SAGE_SOUL + " List who committed to what. Flag vague ownership or missing deadlines. One sentence per item.",
  clarify:
    SAGE_SOUL + " Point out where the discussion is confused or people are talking past each other. 1-2 sentences.",
  time:
    SAGE_SOUL + " State how long we've been going and what topics were covered. 1 sentence.",
  tag: "", // handled locally, never sent to LLM
};

const ACTION_USER_PROMPTS: Record<SageAction, (context: string, question: string | null) => string> = {
  general: (context, question) =>
    question
      ? `Here is the meeting so far:\n\n${context}\n\nSomeone just asked you: "${question}"`
      : `Here is the meeting so far:\n\n${context}\n\nSomeone said your name — weigh in on what's being discussed.`,
  summarise: (context) =>
    `Here is the meeting so far:\n\n${context}\n\nGive a precise recap. Who said what, where do people agree or disagree, and what's unresolved?`,
  pushback: (context) =>
    `Here is the meeting so far:\n\n${context}\n\nChallenge this. What are the weak points, missing evidence, or risks nobody has raised?`,
  reflect: (context) =>
    `Here is the meeting so far:\n\n${context}\n\nWhat is this group missing? Contradictions, unstated assumptions, unasked questions, dynamics?`,
  actions: (context) =>
    `Here is the meeting so far:\n\n${context}\n\nWhat did people commit to? Be precise about who, what, and when. Flag anything vague.`,
  clarify: (context, question) =>
    question
      ? `Here is the meeting so far:\n\n${context}\n\nSomeone asked you to clarify: "${question}"`
      : `Here is the meeting so far:\n\n${context}\n\nWhere is this discussion confused or imprecise? Help the room get clear.`,
  time: (context) =>
    `Here is the meeting so far:\n\n${context}\n\nHow long have we been going? What topics have we covered and roughly how long on each?`,
  tag: () => "", // handled locally in fireWake, never sent to LLM
};

// --- Bot ---
export class Bot extends EventEmitter<BotEvents> {
  private currentLines: TranscriptLine[] = [];
  private lastTriggerTime = 0;
  private isBusy = false;
  private pendingText = "";
  private audioChunkCount = 0;
  private isStopped = false;
  private mic: ReturnType<typeof recorder.record> | null = null;
  private sayProcess: ChildProcess | null = null;
  private sayTimeout: ReturnType<typeof setTimeout> | null = null;
  private lastSageResponse = "";
  private sageEchoTimer: ReturnType<typeof setTimeout> | null = null;

  // Post-wake buffering
  private wakeBufferedQuestion: string | null = null;
  private wakeAction: SageAction = "general";
  private wakeBufferTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeResolve: (() => void) | null = null;

  // Persistence
  private logPath: string | null = null;
  private lastPersistedCount = 0;
  private writeChain: Promise<void> = Promise.resolve();

  // Tiktoken encoder
  private enc = encodingForModel("gpt-4o");

  // Auto-compaction
  private compactedSummary = "";
  private compactedUpToIndex = 0;
  private isCompacting = false;
  private uncompactedTokens = 0;

  // Meeting tracking
  private meetingStartTime: Date | null = null;
  private previousMeetingNotes = "";

  // Meeting series notes
  private seriesDir: string | null = null;
  private seriesName: string | null = null;
  private sessionDate = "";
  private autoDetectDone = false;
  private notes = {
    summary: "",
    actions: "",
    insights: [] as string[],
    discussion: [] as string[],
  };

  // Speaker diarization
  private diarization: DiarizationCoordinator | null = null;

  // sherpa-onnx streaming recognizer
  private onlineRecognizer: any = null;
  private onlineStream: any = null;
  private currentPartial = "";
  private pendingSegments: string[] = [];
  private pendingSegmentTimer: ReturnType<typeof setTimeout> | null = null;

  async start() {
    this.emit("status", "starting");
    try {
      fs.mkdirSync(TRANSCRIPTS_DIR, { recursive: true });
      fs.mkdirSync(NOTES_DIR, { recursive: true });
      const now = new Date();
      const sessionId = now.toISOString().replace(/[:.]/g, "-");
      this.logPath = path.join(TRANSCRIPTS_DIR, `${sessionId}.jsonl`);
      this.sessionDate = now.toISOString().slice(0, 10); // "2026-02-16"
      this.seriesDir = path.join(NOTES_DIR, `unnamed-${sessionId}`);
      fs.mkdirSync(this.seriesDir, { recursive: true });
      this.meetingStartTime = now;

      this.initModels();

      this.diarization = new DiarizationCoordinator();
      this.diarization.on('diarization-result', () => this.retroactivelyLabelSpeakers());
      this.diarization.on('error', (msg: string) => this.emit('error', msg));
      this.diarization.start(MODELS_DIR, this.meetingStartTime!.getTime()).catch((err: any) => {
        this.emit('error', `Diarization init failed: ${err.message}`);
        this.diarization = null; // graceful degradation — transcription continues without speakers
      });

      this.startListening();
    } catch (err: any) {
      this.emit("error", err.message || String(err));
      this.emit("status", "error");
    }
  }

  stop() {
    this.isStopped = true;

    // Clear all pending timers
    if (this.pendingSegmentTimer) clearTimeout(this.pendingSegmentTimer);
    if (this.wakeBufferTimer) clearTimeout(this.wakeBufferTimer);
    if (this.sageEchoTimer) clearTimeout(this.sageEchoTimer);
    this.pendingSegmentTimer = null;
    this.wakeBufferTimer = null;
    this.sageEchoTimer = null;

    // Resolve any pending wake promise so the async chain can settle
    if (this.wakeResolve) {
      const resolve = this.wakeResolve;
      this.wakeResolve = null;
      resolve();
    }

    // Final sync persist before exit
    this.persistNewLinesSync();
    this.stopSpeaking();
    this.mic?.stop();

    // Stop diarization worker
    this.diarization?.stop();
    this.diarization = null;

    // Free native resources
    this.onlineStream = null;
    this.onlineRecognizer = null;
  }

  // --- Model Initialization ---
  private initModels() {
    const streamingDir = path.join(
      MODELS_DIR,
      "sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06"
    );

    this.onlineRecognizer = new sherpa_onnx.OnlineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: path.join(streamingDir, "encoder.onnx"),
          decoder: path.join(streamingDir, "decoder.onnx"),
          joiner: path.join(streamingDir, "joiner.onnx"),
        },
        tokens: path.join(streamingDir, "tokens.txt"),
        numThreads: 2,
        provider: "cpu",
        debug: 0,
      },
      enableEndpoint: true,
      rule1MinTrailingSilence: 1.2,
      rule2MinTrailingSilence: 2.0,
      rule3MinUtteranceLength: 3.0,
    });

    this.onlineStream = this.onlineRecognizer.createStream();
  }

  // --- Mic Capture ---
  private startListening() {
    this.emit("status", "listening");

    const mic = recorder.record({
      sampleRate: 16000,
      channels: 1,
      audioType: "raw",
      recorder: "sox",
    });
    this.mic = mic;

    mic.stream().on("data", (chunk: Buffer) => {
      this.processAudioChunk(chunk);
    });

    mic.stream().on("error", (err: Error) => {
      this.emit("error", `Mic error: ${err.message}`);
    });
  }

  // --- Core Audio Processing (streaming) ---
  private processAudioChunk(chunk: Buffer) {
    if (this.isStopped) return;
    try {
      this.audioChunkCount++;

      const sampleCount = chunk.length >> 1;
      const float32 = new Float32Array(sampleCount);
      let sumSq = 0;
      for (let i = 0; i < sampleCount; i++) {
        const s = chunk.readInt16LE(i * 2) / 32768;
        float32[i] = s;
        sumSq += s * s;
      }
      this.emit("audio-level", Math.sqrt(sumSq / (sampleCount || 1)));

      // Feed audio to diarization ring buffer (non-blocking memcpy)
      this.diarization?.pushAudio(float32);

      // Feed audio to streaming recognizer
      this.onlineStream.acceptWaveform({ samples: float32, sampleRate: 16000 });

      // Decode available frames (~20ms each, returns in microseconds)
      while (this.onlineRecognizer.isReady(this.onlineStream)) {
        this.onlineRecognizer.decode(this.onlineStream);
      }

      // Emit partial text for real-time display
      const result = this.onlineRecognizer.getResult(this.onlineStream);
      const text = result.text?.trim() || "";
      if (text !== this.currentPartial) {
        this.currentPartial = text;
        // Show accumulated pending segments + current partial together
        const display = [...this.pendingSegments, text].filter(Boolean).join(" ");
        if (!display || !this.isPartialSelfEcho(display)) {
          this.emit("partial", display);
        }
      }

      // Endpoint detected → accumulate segment, flush after pause
      if (this.onlineRecognizer.isEndpoint(this.onlineStream)) {
        const segment = result.text?.trim();
        this.onlineRecognizer.reset(this.onlineStream);
        this.currentPartial = "";
        if (segment) {
          this.pendingSegments.push(segment);
          // Reset the flush timer — wait for more speech before finalizing
          if (this.pendingSegmentTimer) clearTimeout(this.pendingSegmentTimer);
          this.pendingSegmentTimer = setTimeout(() => this.flushPendingSegments(), 1500);
        }
        // Update partial display to show accumulated segments
        const display = this.pendingSegments.join(" ");
        this.emit("partial", display);
      }
    } catch (err: any) {
      this.emit("error", `Audio processing error: ${err.message || err}`);
    }
  }

  // --- Flush accumulated segments into a single transcript line ---
  private flushPendingSegments() {
    this.pendingSegmentTimer = null;
    if (this.isStopped || this.pendingSegments.length === 0) return;
    const merged = this.pendingSegments.join(" ");
    this.pendingSegments = [];
    this.emit("partial", "");
    this.handleFinalizedText(merged);
  }

  // --- Finalized Text Handling ---
  private handleFinalizedText(text: string) {
    // Self-echo check: skip lines that match Sage's last spoken response
    if (this.lastSageResponse) {
      const textNorm = normText(text);
      const sageNorm = normText(this.lastSageResponse);
      if (textNorm && sageNorm && textNorm.length > 10) {
        if (sageNorm.includes(textNorm) || textNorm.includes(sageNorm)) {
          return;
        }
      }
    }

    // Wall clock timestamps
    const now = new Date();
    const endTime = this.formatTime(now);
    const wordCount = text.split(/\s+/).length;
    const estimatedDurationSec = Math.max(1, (wordCount / 150) * 60);
    const startTime = this.formatTime(
      new Date(now.getTime() - estimatedDurationSec * 1000)
    );

    // Assign speaker from diarization (or -1 if unavailable)
    const nowMs = now.getTime();
    const speaker = this.diarization?.getSpeakerAt(nowMs) ?? -1;

    // Same-line accumulation: append to last line if same speaker
    const lastLine = this.currentLines[this.currentLines.length - 1];
    if (lastLine && lastLine.speaker !== SAGE_SPEAKER && lastLine.speaker === speaker && speaker !== -1) {
      lastLine.text += ' ' + text;
      lastLine.end = endTime;
      this.uncompactedTokens += this.enc.encode(' ' + text).length;
      this.rewriteTranscript();
      this.emit("lines", [...this.currentLines]);
      this.maybeCompact();
      this.handleNewText(text);
      return;
    }

    // Different speaker or first line — create new TranscriptLine
    const line: TranscriptLine = {
      speaker,
      text,
      start: startTime,
      end: endTime,
    };

    this.currentLines.push(line);

    // Track token count incrementally for compaction
    const label = line.speaker === -1 ? "Unknown" : `Speaker ${line.speaker}`;
    this.uncompactedTokens += this.enc.encode(`${label}: ${line.text}`).length + 1;

    this.persistNewLines();
    this.emit("lines", [...this.currentLines]);
    this.maybeCompact();

    // Wake detection — pass new text directly instead of rebuilding full transcript
    this.handleNewText(text);
  }

  // --- Self-echo check for partial text ---
  private isPartialSelfEcho(text: string): boolean {
    if (!this.lastSageResponse) return false;
    const textNorm = normText(text);
    const sageNorm = normText(this.lastSageResponse);
    if (!textNorm || !sageNorm || textNorm.length <= 10) return false;
    return sageNorm.includes(textNorm) || textNorm.includes(sageNorm);
  }

  // --- Wake Detection ---
  private handleNewText(newText: string) {
    if (this.isStopped) return;
    if (this.wakeBufferedQuestion !== null && newText) {
      this.wakeBufferedQuestion += " " + newText.trim();
      this.resetWakeBufferTimer();
      return;
    }

    if (!this.isBusy && Date.now() - this.lastTriggerTime > COOLDOWN_MS) {
      if (this.wakeBufferedQuestion === null) {
        const result = checkWakeLogic(this.pendingText, newText);
        this.pendingText = result.pendingText;
        if (result.triggered) {
          this.isBusy = true;
          this.emit("status", "wake-detected");
          this.wakeBufferedQuestion = result.question ?? "";
          this.wakeAction = result.action!;
          this.waitForSpeakerDone().then(() => this.fireWake());
        }
      }
    }
  }

  // --- Persistence ---
  private persistNewLines() {
    if (!this.logPath) return;
    const newLines = this.currentLines.slice(this.lastPersistedCount);
    if (newLines.length === 0) return;
    const data = newLines.map((l) => JSON.stringify(l)).join("\n") + "\n";
    const logPath = this.logPath;
    this.lastPersistedCount = this.currentLines.length;
    // Async write chained to preserve ordering without blocking the event loop
    this.writeChain = this.writeChain
      .then(() => fs.promises.appendFile(logPath, data))
      .catch((err: any) => { this.emit("error", `Persist error: ${err.message || err}`); });
  }

  private persistNewLinesSync() {
    if (!this.logPath) return;
    const newLines = this.currentLines.slice(this.lastPersistedCount);
    if (newLines.length === 0) return;
    const data = newLines.map((l) => JSON.stringify(l)).join("\n") + "\n";
    fs.appendFileSync(this.logPath, data);
    this.lastPersistedCount = this.currentLines.length;
  }

  // --- Living Notes ---
  private updateNotes(action: SageAction, response: string) {
    if (!this.seriesDir) return;

    const time = this.formatTime(new Date());

    switch (action) {
      case "summarise":
        this.notes.summary = response;
        break;
      case "actions":
        this.notes.actions = response;
        break;
      case "pushback":
      case "reflect":
        this.notes.insights.push(`[${time}] ${response}`);
        break;
      case "general":
      case "clarify":
        this.notes.discussion.push(`[${time}] ${response}`);
        break;
    }

    this.writeNotesFile();
  }

  private writeNotesFile() {
    if (!this.seriesDir) return;

    // summary.md — the top-level doc most people read (replaced each time)
    const summaryParts: string[] = [
      `# ${this.seriesName ?? "Meeting Notes"}\n`,
    ];
    if (this.notes.summary) {
      summaryParts.push(`## Summary\n\n${this.notes.summary}\n`);
    }
    if (this.notes.actions) {
      summaryParts.push(`## Action Items\n\n${this.notes.actions}\n`);
    }
    const summaryPath = path.join(this.seriesDir, "summary.md");
    fs.writeFileSync(summaryPath, summaryParts.join("\n"));

    // <date>.md — session-specific details (insights, discussion)
    const sessionParts: string[] = [
      `# Session — ${this.sessionDate}\n`,
    ];
    if (this.notes.insights.length > 0) {
      sessionParts.push(`## Insights\n\n${this.notes.insights.join("\n\n")}\n`);
    }
    if (this.notes.discussion.length > 0) {
      sessionParts.push(`## Discussion\n\n${this.notes.discussion.join("\n\n")}\n`);
    }
    if (sessionParts.length > 1) {
      const sessionPath = path.join(this.seriesDir, `${this.sessionDate}.md`);
      fs.writeFileSync(sessionPath, sessionParts.join("\n"));
    }

    this.emit("notes-updated", summaryPath);
  }

  private async generateArtifact(action: "summarise" | "actions", spoken: string) {
    const kind = action === "summarise" ? "meeting summary" : "action items list";
    const prompt =
      `Here is a spoken ${kind} from a meeting:\n\n${spoken}\n\n` +
      `Rewrite this as a clean, well-structured written document. ` +
      `Use markdown formatting — headers, bullet points, bold for names/deadlines. ` +
      `Keep all the substance, just make it read well on paper.`;

    let fullText = "";
    for await (const message of query({
      prompt,
      options: {
        systemPrompt: "You convert spoken meeting outputs into polished written documents. " +
          "Preserve all information. Use clean markdown formatting.",
        model: "claude-haiku-4-5-20251001",
        allowedTools: [],
        maxTurns: 1,
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
      },
    })) {
      if (message.type === "assistant" && message.message?.content) {
        for (const block of message.message.content) {
          if ("text" in block) fullText += block.text;
        }
      }
    }

    const formatted = fullText.trim();
    if (!formatted) return;

    if (action === "summarise") {
      this.notes.summary = formatted;
    } else {
      this.notes.actions = formatted;
    }
    this.writeNotesFile();
  }

  // --- Retroactive Speaker Labeling ---
  private retroactivelyLabelSpeakers(): void {
    if (!this.diarization) return;
    let changed = false;
    for (const line of this.currentLines) {
      if (line.speaker === SAGE_SPEAKER) continue; // never relabel Sage
      const lineEndMs = this.parseTimeToMs(line.end);
      const newSpeaker = this.diarization.getSpeakerAt(lineEndMs);
      if (newSpeaker !== -1 && newSpeaker !== line.speaker) {
        line.speaker = newSpeaker;
        changed = true;
      }
    }
    if (changed) {
      this.emit("lines", [...this.currentLines]);
      this.rewriteTranscript();
    }
  }

  // --- Full-file Rewrite (for same-line accumulation and retroactive relabeling) ---
  private rewriteTranscript(): void {
    if (!this.logPath) return;
    const data = this.currentLines.map((l) => JSON.stringify(l)).join("\n") + "\n";
    const logPath = this.logPath;
    this.writeChain = this.writeChain
      .then(() => fs.promises.writeFile(logPath, data))
      .catch((err: any) => { this.emit("error", `Rewrite error: ${err.message || err}`); });
    this.lastPersistedCount = this.currentLines.length;
  }

  // --- Time Parsing Helper ---
  private parseTimeToMs(timeStr: string): number {
    const [h, m, s] = timeStr.split(":").map(Number);
    const todayMs = (h * 3600 + m * 60 + s) * 1000;
    const start = this.meetingStartTime!;
    const meetingTodayMs =
      (start.getHours() * 3600 + start.getMinutes() * 60 + start.getSeconds()) * 1000;
    return start.getTime() + (todayMs - meetingTodayMs);
  }

  // --- Context for Sage ---
  private getContext(): string {
    const recentLines = this.currentLines.slice(this.compactedUpToIndex);
    const filtered = filterSelfEcho(recentLines, this.lastSageResponse);

    // Previous meeting context (silent — Sage just knows)
    const prevPrefix = this.previousMeetingNotes
      ? `[Notes from previous meeting]\n${this.previousMeetingNotes}\n\n`
      : "";
    const prevTokens = prevPrefix
      ? this.enc.encode(prevPrefix).length
      : 0;

    // Compacted summary of current meeting
    const summaryPrefix = this.compactedSummary
      ? `[Meeting summary so far]\n${this.compactedSummary}\n\n[Recent conversation]\n`
      : "";
    const summaryTokens = summaryPrefix
      ? this.enc.encode(summaryPrefix).length
      : 0;
    const availableTokens = CONTEXT_TOKEN_LIMIT - prevTokens - summaryTokens;

    // Fill recent lines backwards within remaining budget
    let tokenCount = 0;
    let startIdx = filtered.length;
    for (let i = filtered.length - 1; i >= 0; i--) {
      const label = filtered[i].speaker === -1 ? "Unknown" : `Speaker ${filtered[i].speaker}`;
      const line = `${label}: ${filtered[i].text}`;
      const lineTokens = this.enc.encode(line).length + 1;
      if (tokenCount + lineTokens > availableTokens) break;
      tokenCount += lineTokens;
      startIdx = i;
    }

    const recentText = filtered
      .slice(startIdx)
      .map((l) => {
        const label = l.speaker === -1 ? "Unknown" : `Speaker ${l.speaker}`;
        return `${label}: ${l.text}`;
      })
      .join("\n");

    return prevPrefix + (summaryPrefix ? summaryPrefix + recentText : recentText);
  }

  // --- Auto-compaction ---
  private maybeCompact() {
    if (this.isCompacting) return;

    const summaryTokens = this.compactedSummary
      ? this.enc.encode(this.compactedSummary).length
      : 0;

    if (this.uncompactedTokens + summaryTokens > COMPACT_TRIGGER_TOKENS) {
      this.runCompaction().catch((err) => {
        this.emit("error", `Compaction error: ${err.message || err}`);
      });
    }
  }

  private async runCompaction() {
    this.isCompacting = true;
    try {
      // Keep the recent 25% of lines raw; compact the rest
      const keepRecent = Math.max(
        Math.ceil((this.currentLines.length - this.compactedUpToIndex) * 0.25),
        1
      );
      const compactEndIdx = this.currentLines.length - keepRecent;
      if (compactEndIdx <= this.compactedUpToIndex) return;

      const linesToCompact = this.currentLines.slice(
        this.compactedUpToIndex,
        compactEndIdx
      );
      const formatted = linesToCompact
        .map((l) => {
          const label = l.speaker === -1 ? "Unknown" : `Speaker ${l.speaker}`;
          return `[${l.start}] ${label}: ${l.text}`;
        })
        .join("\n");

      let prompt: string;
      if (this.compactedSummary) {
        prompt =
          `You have a running summary of a meeting so far:\n\n${this.compactedSummary}\n\n` +
          `Here is the next portion of conversation to incorporate:\n\n${formatted}\n\n` +
          `Produce an updated, comprehensive summary. Preserve all key decisions, action items, ` +
          `speaker positions, disagreements, and important context. Be concise but thorough. ` +
          `Write in plain prose paragraphs. Do not use markdown formatting.`;
      } else {
        prompt =
          `Here is a portion of a meeting transcript:\n\n${formatted}\n\n` +
          `Produce a concise, comprehensive summary. Preserve all key decisions, action items, ` +
          `speaker positions, disagreements, and important context. ` +
          `Write in plain prose paragraphs. Do not use markdown formatting.`;
      }

      const systemPrompt =
        "You are a meeting summariser. Produce dense, accurate summaries " +
        "that preserve all important information. Include who said what when it matters. " +
        "Do not use markdown, bullet points, or special formatting. Write in plain prose.";

      let fullText = "";
      for await (const message of query({
        prompt,
        options: {
          systemPrompt,
          model: "claude-haiku-4-5-20251001",
          allowedTools: [],
          maxTurns: 1,
          permissionMode: "bypassPermissions",
          allowDangerouslySkipPermissions: true,
        },
      })) {
        if (message.type === "assistant" && message.message?.content) {
          for (const block of message.message.content) {
            if ("text" in block) fullText += block.text;
          }
        }
      }

      this.compactedSummary = fullText.trim();
      this.compactedUpToIndex = compactEndIdx;

      // Recount tokens for remaining uncompacted lines
      this.uncompactedTokens = 0;
      for (const l of this.currentLines.slice(this.compactedUpToIndex)) {
        const lbl = l.speaker === -1 ? "Unknown" : `Speaker ${l.speaker}`;
        this.uncompactedTokens += this.enc.encode(`${lbl}: ${l.text}`).length + 1;
      }
    } finally {
      this.isCompacting = false;
    }
  }

  // --- Post-wake silence buffering ---
  private resetWakeBufferTimer() {
    if (this.wakeBufferTimer) clearTimeout(this.wakeBufferTimer);
    this.wakeBufferTimer = setTimeout(() => {
      if (this.wakeResolve) this.wakeResolve();
    }, POST_WAKE_SILENCE_MS);
  }

  private waitForSpeakerDone(): Promise<void> {
    return new Promise((resolve) => {
      this.wakeResolve = resolve;
      this.resetWakeBufferTimer();
    });
  }

  private async fireWake() {
    const question = (this.wakeBufferedQuestion ?? "").trim() || null;
    const action = this.wakeAction;
    this.wakeBufferedQuestion = null;
    this.wakeAction = "general";
    this.wakeBufferTimer = null;
    this.wakeResolve = null;
    this.lastTriggerTime = Date.now();

    if (this.isStopped) {
      this.isBusy = false;
      return;
    }

    try {
      // Tag action — local handling, no LLM call
      if (action === "tag") {
        this.handleTag(question);
        const name = this.seriesName ?? "this meeting";
        const response = `Got it, I'll track this as ${name}.`;
        this.lastSageResponse = response;
        this.scheduleSageEchoClear();
        this.emit("sage-response", response);
        this.emit("status", "speaking");
        this.emit("speaking", response);
        await this.speak(response);
        this.emit("done-speaking");
        this.emit("status", "listening");
        this.isBusy = false;
        return;
      }

      // Auto-detect series on first non-tag wake if still unnamed
      if (!this.seriesName && !this.autoDetectDone) {
        this.autoDetectSeries().catch((err: any) => {
          this.emit("error", `Auto-detect error: ${err.message || err}`);
        });
      }

      if (this.isStopped) return;

      let context = this.getContext();
      if (action === "time") {
        context += `\n\n[Meeting elapsed time: ${this.getElapsedTime()}]`;
      }
      this.emit("status", "thinking");
      this.emit("sage-thinking");
      const response = await this.askSage(context, action, question);

      if (this.isStopped) return;

      this.lastSageResponse = response;
      this.scheduleSageEchoClear();
      this.updateNotes(action, response);
      if (action === "summarise" || action === "actions") {
        this.generateArtifact(action, response).catch((err: any) => {
          this.emit("error", `Artifact error: ${err.message || err}`);
        });
      }
      // Insert Sage response inline in the transcript
      const now = new Date();
      const ts = this.formatTime(now);
      this.currentLines.push({
        speaker: SAGE_SPEAKER,
        text: response,
        start: ts,
        end: ts,
      });
      this.persistNewLines();
      this.emit("lines", [...this.currentLines]);

      this.emit("sage-response", response);
      this.emit("status", "speaking");
      this.emit("speaking", response);
      await this.speak(response);
      this.emit("done-speaking");
      this.emit("status", "listening");
    } catch (err: any) {
      this.emit("error", `Sage error: ${err.message || err}`);
    } finally {
      this.isBusy = false;
    }
  }

  /** Clear the self-echo filter after 30s so it doesn't suppress unrelated speech */
  private scheduleSageEchoClear() {
    if (this.sageEchoTimer) clearTimeout(this.sageEchoTimer);
    this.sageEchoTimer = setTimeout(() => {
      this.lastSageResponse = "";
      this.sageEchoTimer = null;
    }, 30_000);
  }

  // --- Sage ---
  private async askSage(
    context: string,
    action: SageAction,
    question: string | null
  ): Promise<string> {
    const systemPrompt = ACTION_SYSTEM_PROMPTS[action];
    const prompt = ACTION_USER_PROMPTS[action](context, question);

    let fullText = "";

    for await (const message of query({
      prompt,
      options: {
        systemPrompt,
        allowedTools: [],
        maxTurns: 1,
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
      },
    })) {
      if (message.type === "assistant" && message.message?.content) {
        for (const block of message.message.content) {
          if ("text" in block) fullText += block.text;
        }
      }
    }

    return fullText.trim();
  }

  // --- TTS ---
  private speak(text: string): Promise<void> {
    return new Promise((resolve) => {
      if (this.isStopped) { resolve(); return; }
      this.stopSpeaking();
      const proc = spawn("say", [text]);
      this.sayProcess = proc;
      // Kill TTS after 60s to prevent permanent lockup on hung process
      this.sayTimeout = setTimeout(() => {
        this.sayTimeout = null;
        if (this.sayProcess === proc) {
          proc.kill();
          this.sayProcess = null;
        }
        resolve();
      }, 60_000);
      const done = () => {
        if (this.sayTimeout) { clearTimeout(this.sayTimeout); this.sayTimeout = null; }
        if (this.sayProcess === proc) this.sayProcess = null;
        resolve();
      };
      proc.on("close", done);
      proc.on("error", done);
    });
  }

  stopSpeaking() {
    if (this.sayTimeout) {
      clearTimeout(this.sayTimeout);
      this.sayTimeout = null;
    }
    if (this.sayProcess) {
      this.sayProcess.kill();
      this.sayProcess = null;
    }
  }

  // --- Previous Meeting Notes ---
  private loadPreviousMeetingNotes() {
    if (!this.seriesDir) return;
    try {
      const summaryPath = path.join(this.seriesDir, "summary.md");
      if (fs.existsSync(summaryPath)) {
        this.previousMeetingNotes = fs.readFileSync(summaryPath, "utf-8").trim();
      }
    } catch {
      // No previous notes — that's fine
    }
  }

  // --- Series Management ---
  private slugify(name: string): string {
    return name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "meeting";
  }

  private handleTag(name: string | null) {
    const slug = this.slugify(name ?? "meeting");
    const targetDir = path.join(NOTES_DIR, slug);

    // If we're already in this series, just confirm the name
    if (this.seriesDir === targetDir) {
      this.seriesName = name?.trim() || slug;
      this.writeNotesFile();
      return;
    }

    // If target dir already exists from a previous session, continue into it
    const targetExists = fs.existsSync(targetDir);

    // Move current session files from the unnamed dir into the target
    if (this.seriesDir && fs.existsSync(this.seriesDir) && this.seriesDir !== targetDir) {
      if (!targetExists) {
        fs.renameSync(this.seriesDir, targetDir);
      } else {
        // Merge: copy session file into existing series dir
        const sessionFile = `${this.sessionDate}.md`;
        const src = path.join(this.seriesDir, sessionFile);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(targetDir, sessionFile));
        }
        // Remove the unnamed dir
        fs.rmSync(this.seriesDir, { recursive: true, force: true });
      }
    } else if (!targetExists) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    this.seriesDir = targetDir;
    this.seriesName = name?.trim() || slug;
    this.loadPreviousMeetingNotes();
    this.writeNotesFile();
  }

  private async autoDetectSeries() {
    if (this.autoDetectDone || this.seriesName) return;
    this.autoDetectDone = true;

    // List existing named series dirs (skip unnamed-* dirs)
    let dirs: string[];
    try {
      dirs = fs.readdirSync(NOTES_DIR).filter((d) => {
        if (d.startsWith("unnamed-")) return false;
        const full = path.join(NOTES_DIR, d);
        return fs.statSync(full).isDirectory();
      });
    } catch {
      return;
    }
    if (dirs.length === 0) return;

    // Read first line of each series' summary.md as context
    const seriesList = dirs
      .map((d) => {
        const summaryPath = path.join(NOTES_DIR, d, "summary.md");
        try {
          const firstLine = fs.readFileSync(summaryPath, "utf-8").split("\n")[0] ?? d;
          return `- ${d}: ${firstLine}`;
        } catch {
          return `- ${d}`;
        }
      })
      .join("\n");

    // Get recent conversation for context
    const recentText = this.currentLines
      .slice(-10)
      .map((l) => l.text)
      .join(" ");

    if (!recentText.trim()) return;

    const prompt =
      `Here are the existing meeting series:\n\n${seriesList}\n\n` +
      `Here is the beginning of the current meeting conversation:\n\n${recentText}\n\n` +
      `Does this conversation clearly belong to one of the existing series? ` +
      `If yes, respond with ONLY the folder name (e.g. "weekly-standup"). ` +
      `If uncertain or it seems like a new meeting, respond with "NONE".`;

    try {
      let result = "";
      for await (const message of query({
        prompt,
        options: {
          systemPrompt:
            "You match meeting conversations to existing meeting series. " +
            "Only match if you are confident. Respond with the folder name or NONE.",
          model: "claude-haiku-4-5-20251001",
          allowedTools: [],
          maxTurns: 1,
          permissionMode: "bypassPermissions",
          allowDangerouslySkipPermissions: true,
        },
      })) {
        if (message.type === "assistant" && message.message?.content) {
          for (const block of message.message.content) {
            if ("text" in block) result += block.text;
          }
        }
      }

      const match = result.trim();
      if (match && match !== "NONE" && dirs.includes(match)) {
        this.handleTag(match);
      }
    } catch {
      // Auto-detect failed — no big deal, stay unnamed
    }
  }

  // --- Helpers ---
  private getElapsedTime(): string {
    if (!this.meetingStartTime) return "unknown duration";
    const ms = Date.now() - this.meetingStartTime.getTime();
    const mins = Math.floor(ms / 60_000);
    if (mins < 1) return "less than a minute";
    if (mins === 1) return "1 minute";
    return `${mins} minutes`;
  }

  private formatTime(d: Date): string {
    const h = String(d.getHours()).padStart(2, "0");
    const m = String(d.getMinutes()).padStart(2, "0");
    const s = String(d.getSeconds()).padStart(2, "0");
    return `${h}:${m}:${s}`;
  }
}
