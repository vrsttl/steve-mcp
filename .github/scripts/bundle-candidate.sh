#!/usr/bin/env bash
# Packs the commits an authoring job made on top of <base> for the trusted publisher
# (.github/actions/publish-candidate). Only committed work travels; the publisher validates it.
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
git bundle create --quiet "$OUT/candidate.bundle" "${BASE}..HEAD"
echo "Bundled $(git rev-list --count "${BASE}..HEAD") commit(s): ${BASE}..${HEAD_SHA}"
