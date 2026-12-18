#!/usr/bin/env bash
# Publisher check right before it pushes or posts: the PR is still open and nobody stopped the
# loop with needs-human-review while Claude worked. Read-only: no budget, no label changes.
# Usage: loop-eligible.sh <pr>
# Env: GH_REPO, GH_TOKEN. Output (to $GITHUB_OUTPUT when set, always echoed): ok=true|false.
set -euo pipefail

PR="${1:-}"
if ! [[ "$PR" =~ ^[0-9]+$ ]]; then
  echo "usage: $0 <pr-number>" >&2
  exit 2
fi

JSON=$(gh pr view "$PR" --json state,labels)
OK=$(jq -r '.state == "OPEN" and ((.labels | map(.name) | index("needs-human-review")) == null)' <<<"$JSON")
if [ "$OK" != "true" ]; then
  echo "::notice::PR #${PR} is closed or has needs-human-review; publishing nothing"
  OK=false
fi
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "ok=${OK}" >> "$GITHUB_OUTPUT"
fi
echo "output: ok=${OK}"
