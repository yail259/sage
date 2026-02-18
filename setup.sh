#!/bin/bash
set -e

echo "=== Geneva Meeting Bot Setup ==="
echo ""

# Check macOS
if [[ "$(uname)" != "Darwin" ]]; then
  echo "ERROR: This only works on macOS"
  exit 1
fi

# 1. System deps
echo "1/3 Installing system dependencies..."
if ! command -v sox &> /dev/null; then
  echo "  Installing sox (for mic recording)..."
  brew install sox
else
  echo "  sox already installed"
fi

# 2. Node deps
echo ""
echo "2/3 Installing Node.js dependencies..."
npm install

# 3. Download sherpa-onnx models
echo ""
echo "3/3 Downloading speech models..."
MODELS_DIR="./models"
mkdir -p "$MODELS_DIR"

# STT: Kroko streaming model (real-time transcription, better quality than Zipformer)
KROKO_DIR="$MODELS_DIR/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06"
if [ ! -d "$KROKO_DIR" ]; then
  echo "  Downloading Kroko streaming model (~71MB)..."
  mkdir -p "$KROKO_DIR"
  HF_BASE="https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-en-kroko-2025-08-06/resolve/main"
  curl -SL "$HF_BASE/encoder.onnx" -o "$KROKO_DIR/encoder.onnx"
  curl -SL "$HF_BASE/decoder.onnx" -o "$KROKO_DIR/decoder.onnx"
  curl -SL "$HF_BASE/joiner.onnx" -o "$KROKO_DIR/joiner.onnx"
  curl -SL "$HF_BASE/tokens.txt" -o "$KROKO_DIR/tokens.txt"
else
  echo "  Kroko streaming model already downloaded"
fi

# 4. Verify Claude CLI
echo ""
echo "Checking Claude CLI..."
if command -v claude &> /dev/null; then
  echo "  claude CLI found"
else
  echo "  WARNING: claude CLI not found. Install Claude Code first."
  echo "  Visit: https://docs.anthropic.com/en/docs/claude-code"
fi

echo ""
echo "=== Setup Complete ==="
echo "Models: $(du -sh $MODELS_DIR 2>/dev/null | cut -f1)"
echo ""
echo "To run:"
echo "  npm start"
echo ""
echo "Then join a meeting and say 'Hey Sage' to trigger a response."
echo ""
echo "Triggers:"
echo "  'Hey Sage'        - general response"
echo "  'Sage summarise'  - summarise discussion"
echo "  'Sage pushback'   - devil's advocate"
echo "  'Sage reflect'    - surface blind spots"
echo "  'Sage actions'    - extract action items"
echo "  'Sage clarify'    - clarify ambiguity"
echo "  'Sage time'       - meeting duration"
