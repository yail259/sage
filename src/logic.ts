import type { TranscriptLine } from "./bot.js";

// --- Same-line Accumulation ---

/**
 * Should the new text be appended to the last transcript line (same speaker continuing)
 * rather than creating a new line?
 */
export function shouldAccumulateLine(
  lastLine: { speaker: number } | undefined,
  newSpeaker: number,
  sageSpeaker: number
): boolean {
  if (!lastLine) return false;
  if (lastLine.speaker === sageSpeaker) return false;
  if (newSpeaker === -1) return false;
  if (lastLine.speaker !== newSpeaker) return false;
  return true;
}

// --- Timestamp Conversion ---

/**
 * Convert a wall-clock "HH:MM:SS" string to epoch milliseconds,
 * anchored to the meeting start time.
 */
export function parseTimeToMs(timeStr: string, meetingStart: Date): number {
  const [h, m, s] = timeStr.split(":").map(Number);
  const todayMs = (h * 3600 + m * 60 + s) * 1000;
  const meetingTodayMs =
    (meetingStart.getHours() * 3600 +
      meetingStart.getMinutes() * 60 +
      meetingStart.getSeconds()) *
    1000;
  return meetingStart.getTime() + (todayMs - meetingTodayMs);
}

// --- Action Types ---

export type SageAction =
  | "general"
  | "summarise"
  | "pushback"
  | "reflect"
  | "actions"
  | "clarify"
  | "time"
  | "tag";

// --- Wake Detection ---

// Each pattern maps to an action. Order matters — more specific patterns first.
const ACTION_PATTERNS: { pattern: RegExp; action: SageAction }[] = [
  { pattern: /sage[\s,]+summari[sz]e/i, action: "summarise" },
  { pattern: /sage[\s,]+summary/i, action: "summarise" },
  { pattern: /sage[\s,]+pushback/i, action: "pushback" },
  { pattern: /sage[\s,]+push[\s,]+back/i, action: "pushback" },
  { pattern: /sage[\s,]+reflect/i, action: "reflect" },
  { pattern: /sage[\s,]+actions/i, action: "actions" },
  { pattern: /sage[\s,]+action[\s,]+items/i, action: "actions" },
  { pattern: /sage[\s,]+clarify/i, action: "clarify" },
  { pattern: /sage[\s,]+time/i, action: "time" },
  { pattern: /sage[\s,]+how[\s,]+long/i, action: "time" },
  { pattern: /sage[\s,]+timer/i, action: "time" },
  { pattern: /sage[\s,]+this is/i, action: "tag" },
  { pattern: /sage[\s,]+call this/i, action: "tag" },
  // General triggers (must come last)
  { pattern: /hey[\s,]+sage/i, action: "general" },
  { pattern: /what do you think[\s,]*sage/i, action: "general" },
  { pattern: /sage[\s,]+what do you think/i, action: "general" },
  { pattern: /ask[\s,]+sage/i, action: "general" },
  { pattern: /sage[\s,]+can you/i, action: "general" },
  { pattern: /sage[\s,]+please/i, action: "general" },
  { pattern: /sage[\s,]+help/i, action: "general" },
];

// Flat list for backwards-compatible usage
export const WAKE_PATTERNS = ACTION_PATTERNS.map((ap) => ap.pattern);

/**
 * Scan a sliding buffer for wake phrases.
 * Returns the updated buffer, whether a wake was detected, and which action.
 */
export function checkWake(
  pendingText: string,
  newText: string,
  patterns: { pattern: RegExp; action: SageAction }[] = ACTION_PATTERNS
): {
  triggered: boolean;
  action: SageAction | null;
  question: string | null;
  pendingText: string;
} {
  const buffer = (pendingText + " " + newText).slice(-300).trim();

  for (const { pattern, action } of patterns) {
    const match = buffer.match(pattern);
    if (match) {
      const afterPhrase = buffer.slice(match.index! + match[0].length).trim();
      return {
        triggered: true,
        action,
        question: afterPhrase || null,
        pendingText: "",
      };
    }
  }
  return { triggered: false, action: null, question: null, pendingText: buffer };
}

// --- Self-echo Filtering ---

export function normText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Remove transcript lines that are echoes of Sage's last spoken response.
 */
export function filterSelfEcho(
  lines: TranscriptLine[],
  lastSageResponse: string
): TranscriptLine[] {
  if (!lastSageResponse) return lines;
  const sageNorm = normText(lastSageResponse);
  if (!sageNorm) return lines;

  return lines.filter((l) => {
    const lineNorm = normText(l.text);
    if (!lineNorm) return true;
    if (sageNorm.includes(lineNorm) && lineNorm.length > 10) return false;
    if (lineNorm.includes(sageNorm) && sageNorm.length > 10) return false;
    return true;
  });
}
