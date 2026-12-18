#!/usr/bin/env bash
# Publisher check right before it pushes or posts: the PR is still open, nobody stopped the
# loop with needs-human-review while Claude worked and, with EXPECTED_BASE_REF, the PR still
# targets the base the candidate merged. Read-only: no budget, no label changes.
# Usage: loop-eligible.sh <pr>
# Env: GH_REPO, GH_TOKEN, EXPECTED_BASE_REF (optional).
# Output (to $GITHUB_OUTPUT when set, always echoed): ok=true|false.
set -euo pipefail

PR="${1:-}"
if ! [[ "$PR" =~ ^[0-9]+$ ]]; then
  echo "usage: $0 <pr-number>" >&2
  exit 2
fi

JSON=$(gh pr view "$PR" --json state,labels,baseRefName)
OK=$(jq -r '.state == "OPEN" and ((.labels | map(.name) | index("needs-human-review")) == null)' <<<"$JSON")
if [ "$OK" != "true" ]; then
  echo "::notice::PR #${PR} is closed or has needs-human-review; publishing nothing"
  OK=false
elif [ -n "${EXPECTED_BASE_REF:-}" ]; then
  LIVE_BASE=$(jq -r '.baseRefName' <<<"$JSON")
  if [ "$LIVE_BASE" != "$EXPECTED_BASE_REF" ]; then
    echo "::notice::PR #${PR} now targets ${LIVE_BASE}, not ${EXPECTED_BASE_REF}; publishing nothing"
    OK=false
  fi
fi
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "ok=${OK}" >> "$GITHUB_OUTPUT"
fi
echo "output: ok=${OK}"
