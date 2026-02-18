#!/usr/bin/env bash
# Generate synthetic multi-speaker test audio from macOS TTS voices.
# Produces: fixture.wav (16kHz mono) + fixture.rttm (ground truth)
#
# Requires: sox, say (macOS)

set -euo pipefail
cd "$(dirname "$0")"

RATE=16000

# --- Speaker lines (voice, text) ---
# Simulate a short meeting with 3 speakers taking turns.
LINES=(
  "Samantha|Good morning everyone. Let's get started with the weekly standup. I think we have a lot to cover today."
  "Daniel|Sure. So last week I finished the authentication module and started on the API integration. It's going well so far."
  "Kathy|Nice work. I've been working on the front end components. The design review went well and I got approval to proceed."
  "Samantha|Great progress. Any blockers anyone wants to raise before we move on?"
  "Daniel|Actually yes. I'm blocked on the database migration. I need access to the staging environment to test it."
  "Kathy|I can help with that. I have admin access. Let me send you the credentials after this meeting."
  "Samantha|Perfect. Let's wrap up. Daniel will continue the API work, Kathy finishes the front end, and I'll review the architecture doc."
)

# Clean up any previous artifacts
rm -f fixture.wav fixture.rttm speaker_*.aiff speaker_*.wav

echo "Generating speaker audio clips..."

OFFSET=0.0
RTTM=""
CONCAT_ARGS=""
SILENCE_GAP=0.8  # seconds of silence between speakers

for i in "${!LINES[@]}"; do
  IFS='|' read -r VOICE TEXT <<< "${LINES[$i]}"

  # Generate speech with macOS say
  say -v "$VOICE" -o "speaker_${i}.aiff" "$TEXT"

  # Convert to 16kHz mono WAV
  sox "speaker_${i}.aiff" -r $RATE -c 1 -b 16 "speaker_${i}.wav"

  # Get duration
  DURATION=$(soxi -D "speaker_${i}.wav")

  # Map voice name to speaker ID
  case "$VOICE" in
    Samantha) SPK="spk0" ;;
    Daniel)   SPK="spk1" ;;
    Kathy)    SPK="spk2" ;;
  esac

  # Write RTTM line: SPEAKER file 1 start duration <NA> <NA> speaker <NA> <NA>
  RTTM+="SPEAKER fixture 1 ${OFFSET} ${DURATION} <NA> <NA> ${SPK} <NA> <NA>"$'\n'

  CONCAT_ARGS+="speaker_${i}.wav "

  # Update offset: current position + duration + silence gap
  OFFSET=$(echo "$OFFSET + $DURATION + $SILENCE_GAP" | bc)
done

echo "Concatenating with silence gaps..."

# Build sox concat command with silence pads between clips
SOX_CMD="sox"
for i in "${!LINES[@]}"; do
  if [ "$i" -gt 0 ]; then
    # Add silence gap before this clip
    SOX_CMD+=" \"|sox -n -r $RATE -c 1 -b 16 -t wav - synth $SILENCE_GAP brownnoise vol 0.001\""
  fi
  SOX_CMD+=" speaker_${i}.wav"
done
SOX_CMD+=" fixture.wav"

eval $SOX_CMD

# Write RTTM
echo -n "$RTTM" > fixture.rttm

# Clean up temp files
rm -f speaker_*.aiff speaker_*.wav

# Print summary
echo ""
echo "Created:"
echo "  fixture.wav  ($(soxi -D fixture.wav)s, $(soxi -r fixture.wav)Hz, mono)"
echo "  fixture.rttm ($(wc -l < fixture.rttm | tr -d ' ') segments)"
echo ""
echo "RTTM contents:"
cat fixture.rttm
