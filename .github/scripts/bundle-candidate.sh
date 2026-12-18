#!/usr/bin/env bash
# Packs the commits an authoring job made on top of <base> for the trusted publisher
# (.github/actions/publish-candidate). Only committed work travels; the publisher validates it.
# The bundle is an artifact anyone with read access can download, so commits that contain a
# value listed in REDACT_VALUES (newline-separated, 6+ characters, as in clean-text.sh), in a
# file version or a commit message, are refused and nothing is bundled.
# Usage: bundle-candidate.sh <base-sha> <out-dir>
set -euo pipefail
BASE="${1:-}"
OUT="${2:-}"
if ! [[ "$BASE" =~ ^[0-9a-f]{40}$ ]] || [ -z "$OUT" ]; then
  echo "usage: $0 <base-sha> <out-dir>" >&2
  exit 2
fi
mkdir -p "$OUT"
echo "$BASE" > "$OUT/base.sha"
HEAD_SHA=$(git rev-parse HEAD)
if [ "$HEAD_SHA" = "$BASE" ]; then
  echo "No new commits on top of ${BASE}"
  exit 0
fi

PATTERNS="$(mktemp)"
printf '%s\n' "${REDACT_VALUES:-}" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | awk 'length($0) >= 6' > "$PATTERNS"
if [ -s "$PATTERNS" ]; then
  # Every commit's message and full patch, merges against each parent (-m), text forced so
  # binary files are searched too.
  # grep reads all input (no -q): an early exit would SIGPIPE git log and fail the pipeline.
  if git log -p -m --text --format='%B' "${BASE}..HEAD" | grep -F -f "$PATTERNS" >/dev/null; then
    rm -f "$PATTERNS"
    echo "::error::A commit on top of ${BASE} contains a sandbox credential; nothing is bundled"
    exit 1
  fi
fi
rm -f "$PATTERNS"

git bundle create --quiet "$OUT/candidate.bundle" "${BASE}..HEAD"
echo "Bundled $(git rev-list --count "${BASE}..HEAD") commit(s): ${BASE}..${HEAD_SHA}"
