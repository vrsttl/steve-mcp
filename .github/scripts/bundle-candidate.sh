#!/usr/bin/env bash
# Packs the commits an authoring job made on top of <base> for the trusted publisher
# (.github/actions/publish-candidate). Only committed work travels; the publisher validates it.
# The bundle is an artifact anyone with read access can download, so commits that contain a
# value listed in REDACT_VALUES (newline-separated, 6+ characters, as in clean-text.sh), in a
# file version, a merge resolution, a commit message or a commit header, are refused and nothing
# is bundled.
# On success it writes <out-dir>/complete; the publisher refuses a handoff without it (a refused
# or failed bundle never looks like "no new commits").
# Usage: bundle-candidate.sh <base-sha> <out-dir>
set -euo pipefail
BASE="${1:-}"
OUT="${2:-}"
if ! [[ "$BASE" =~ ^[0-9a-f]{40}$ ]] || [ -z "$OUT" ]; then
  echo "usage: $0 <base-sha> <out-dir>" >&2
  exit 2
fi
mkdir -p "$OUT"
rm -f "$OUT/complete" "$OUT/candidate.bundle"
echo "$BASE" > "$OUT/base.sha"
HEAD_SHA=$(git rev-parse HEAD)
if [ "$HEAD_SHA" = "$BASE" ]; then
  echo "No new commits on top of ${BASE}"
  echo none > "$OUT/complete"
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
printf '%s\n' "${REDACT_VALUES:-}" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' | awk 'length($0) >= 6' > "$TMP/patterns"
if [ -s "$TMP/patterns" ]; then
  # Every raw commit object (headers and message) and full patch, merges against each parent
  # (-m), as raw text (no textconv drivers, binary files included). A failing log stops the
  # script (set -e).
  git log -p -m --text --no-textconv --pretty=raw "${BASE}..HEAD" > "$TMP/log"
  STATUS=0
  grep -F -f "$TMP/patterns" "$TMP/log" >/dev/null || STATUS=$?
  if [ "$STATUS" -eq 0 ]; then
    echo "::error::A commit on top of ${BASE} contains a sandbox credential; nothing is bundled"
    exit 1
  fi
  if [ "$STATUS" -ne 1 ]; then
    echo "::error::The credential screen failed (grep status ${STATUS}); nothing is bundled"
    exit 1
  fi
fi

git bundle create --quiet "$OUT/candidate.bundle" "${BASE}..HEAD"
echo "Bundled $(git rev-list --count "${BASE}..HEAD") commit(s): ${BASE}..${HEAD_SHA}"
echo bundle > "$OUT/complete"
