import React, { useState, useEffect, useRef } from "react";
import { render, Box, Text, Spacer } from "ink";
import { Bot, SAGE_SPEAKER, type TranscriptLine, type BotStatus } from "./bot.js";

// --- Constants ---
const MAX_VISIBLE_LINES = 20;
const SPEAKER_COLORS = ['cyan', 'green', 'blue', 'yellow', 'magenta', 'white'] as const;

// --- Helpers ---
function statusColor(status: BotStatus): string {
  switch (status) {
    case "listening":
      return "green";
    case "connecting":
    case "starting":
      return "yellow";
    case "thinking":
    case "wake-detected":
      return "cyan";
    case "speaking":
      return "magenta";
    case "error":
      return "red";
  }
}

function statusLabel(status: BotStatus): string {
  switch (status) {
    case "starting":
      return "Starting...";
    case "connecting":
      return "Connecting...";
    case "listening":
      return "Listening";
    case "wake-detected":
      return "Wake detected!";
    case "thinking":
      return "Sage is thinking...";
    case "speaking":
      return "Speaking...";
    case "error":
      return "Error";
  }
}

// --- Components ---

function Header({ status }: { status: BotStatus }) {
  return (
    <Box paddingX={1}>
      <Text bold color="white">
        Geneva
      </Text>
      <Spacer />
      <Text color={statusColor(status)} bold>
        {"● "}
      </Text>
      <Text color={statusColor(status)}>{statusLabel(status)}</Text>
    </Box>
  );
}

function Transcript({
  lines,
  thinking,
  partialText,
}: {
  lines: TranscriptLine[];
  thinking: boolean;
  partialText: string;
}) {
  const visible = lines.slice(-MAX_VISIBLE_LINES);

  return (
    <Box flexDirection="column" paddingX={1} flexGrow={1}>
      {visible.map((line, i) => {
        const isSage = line.speaker === SAGE_SPEAKER;
        return (
          <Box key={`${line.start}-${i}`}>
            <Text dimColor>{line.start.padEnd(8)}</Text>
            <Text> </Text>
            {isSage ? (
              <Text color="magenta" bold>{"Sage".padEnd(11)}</Text>
            ) : line.speaker === -1 ? (
              <Text color="yellow" bold>{"Unknown".padEnd(11)}</Text>
            ) : line.speaker >= 0 ? (
              <Text color={SPEAKER_COLORS[line.speaker % SPEAKER_COLORS.length]} bold>{`Speaker ${line.speaker}`.padEnd(11)}</Text>
            ) : (
              <Text>{"            "}</Text>
            )}
            <Text> </Text>
            <Text color={isSage ? "magenta" : undefined}>{line.text}</Text>
          </Box>
        );
      })}
      {partialText && !thinking && (
        <Box>
          <Text dimColor>{"        "}</Text>
          <Text> </Text>
          <Text dimColor>{"           "}</Text>
          <Text> </Text>
          <Text dimColor italic>{partialText}</Text>
        </Box>
      )}
      {thinking && (
        <Box>
          <Text>{"         "}</Text>
          <Text> </Text>
          <Text color="cyan" bold>{"Sage".padEnd(11)}</Text>
          <Text> </Text>
          <Text color="cyan" italic>thinking...</Text>
        </Box>
      )}
      {lines.length === 0 && !partialText && !thinking && (
        <Text dimColor italic>
          {"  "}Waiting for speech...
        </Text>
      )}
    </Box>
  );
}

const BARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

const LEVEL_HISTORY_LEN = 24; // one per bar column

function ActivityBar({ status, level }: { status: BotStatus; level: number }) {
  const historyRef = useRef<number[]>(new Array(LEVEL_HISTORY_LEN).fill(0));
  const [, tick] = useState(0);
  const active = status === "listening" || status === "wake-detected";

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => tick((t) => t + 1), 60);
    return () => clearInterval(id);
  }, [active]);

  useEffect(() => {
    const h = historyRef.current;
    h.push(level);
    if (h.length > LEVEL_HISTORY_LEN) h.shift();
  }, [level]);

  if (status === "starting" || status === "connecting") {
    return <Box paddingX={1}><Text dimColor>warming up...</Text></Box>;
  }

  const history = historyRef.current;
  const bar = history
    .map((v) => {
      if (!active) return BARS[0];
      const scaled = Math.min(1, v / 0.12);
      const idx = Math.min(BARS.length - 1, Math.round(scaled * (BARS.length - 1)));
      return BARS[idx];
    })
    .join("");

  const color = status === "speaking" ? "magenta" : status === "thinking" ? "cyan" : "green";

  return (
    <Box paddingX={1}>
      <Text color={color}>{bar}</Text>
    </Box>
  );
}

// --- App ---

function App() {
  const [status, setStatus] = useState<BotStatus>("starting");
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [sageThinking, setSageThinking] = useState(false);
  const [partialText, setPartialText] = useState("");
  const [speaking, setSpeaking] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [audioLevel, setAudioLevel] = useState(0);
  const botRef = useRef<Bot | null>(null);

  useEffect(() => {
    const bot = new Bot();
    botRef.current = bot;

    bot.on("status", (s) => setStatus(s));

    bot.on("lines", (snapshot) => {
      setLines(snapshot);
    });

    bot.on("partial", (text) => setPartialText(text));

    bot.on("sage-thinking", () => {
      setSageThinking(true);
    });

    bot.on("sage-response", () => {
      setSageThinking(false);
    });

    bot.on("audio-level", (lvl) => setAudioLevel(lvl));
    bot.on("speaking", () => setSpeaking(true));
    bot.on("done-speaking", () => setSpeaking(false));

    bot.on("error", (msg) => {
      setErrors((prev) => [...prev.slice(-3), msg]);
    });

    bot.start();

    return () => bot.stop();
  }, []);

  return (
    <Box flexDirection="column" minHeight={10}>
      <Header status={status} />
      <Text dimColor>{"━".repeat(60)}</Text>
      <Transcript lines={lines} thinking={sageThinking} partialText={partialText} />
      {speaking && (
        <Box paddingX={1}>
          <Text color="magenta" italic>Speaking aloud...</Text>
        </Box>
      )}
      <Text dimColor>{"━".repeat(60)}</Text>
      <ActivityBar status={status} level={audioLevel} />
      {errors.length > 0 && (
        <Box paddingX={1}>
          <Text color="red">{errors[errors.length - 1]}</Text>
        </Box>
      )}
    </Box>
  );
}

// --- Entry Point ---
const app = render(<App />);

const shutdown = () => {
  app.unmount();
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
