#!/usr/bin/env bash
# Stages Claude's output files for upload, cleaned BEFORE they leave the job: only the expected
# names are copied (replies/<numeric id>.md, comment.md, escalate.md, report.md, and the trusted
# checks.txt and roundtrip.txt), each redacted, mention-neutralised and capped by clean-text.sh.
# Run from a trusted copy (main or the triggering commit), never from the candidate checkout.
# Usage: stage-out.sh <src-dir> <dst-dir>   Env: REDACT_VALUES (newline-separated).
set -euo pipefail

SRC="${1:-}"
DST="${2:-}"
if [ -z "$SRC" ] || [ -z "$DST" ]; then
  echo "usage: $0 <src-dir> <dst-dir>" >&2
  exit 2
fi
HERE="$(dirname "$0")"
mkdir -p "$DST"
[ -d "$SRC" ] || exit 0

for name in comment.md escalate.md report.md checks.txt roundtrip.txt; do
  if [ -f "$SRC/$name" ] && [ ! -L "$SRC/$name" ]; then
    bash "$HERE/clean-text.sh" "$SRC/$name" 40000 > "$DST/$name"
  fi
done
if [ -d "$SRC/replies" ]; then
  mkdir -p "$DST/replies"
  for f in "$SRC"/replies/*.md; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    ID="$(basename "$f" .md)"
    [[ "$ID" =~ ^[0-9]{1,20}$ ]] || continue
    bash "$HERE/clean-text.sh" "$f" 20000 > "$DST/replies/${ID}.md"
  done
fi
