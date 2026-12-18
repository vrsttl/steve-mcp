#!/usr/bin/env bash
# Did a review-loop fix run make progress? (mirrors the webshop's triage-progress.sh)
#
# Usage: loop-progress.sh <pr> <before-sha> review|conflict|ci
#
# Claude can end a run with `subtype: success` without pushing anything. The fix jobs call this
# after a successful Claude step:
#   - the PR head moved                       -> progress
#   - the PR carries needs-human-review       -> Claude escalated on its own
#   - review only: no unresolved CodeRabbit thread still ends on a CodeRabbit comment
#                                             -> nothing to change, replied to threads
#   - otherwise                               -> stalled: the caller treats it as a failed attempt
#
# Env: GH_REPO (owner/repo, required), GH_TOKEN.
# Output (to $GITHUB_OUTPUT when set, always echoed): stalled=true|false.
# Exit: 0 on progress, 1 when stalled (so the job's failure() handlers fire), 2 on usage.
set -euo pipefail

PR="${1:-}"
BEFORE="${2:-}"
KIND="${3:-}"
if ! [[ "$PR" =~ ^[0-9]+$ ]] || ! [[ "$BEFORE" =~ ^[0-9a-f]{40}$ ]] \
  || [[ ! "$KIND" =~ ^(review|conflict|ci)$ ]]; then
  echo "usage: $0 <pr-number> <before-sha> review|conflict|ci" >&2
  exit 2
fi
: "${GH_REPO:?GH_REPO must be set (owner/repo)}"

finish() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "stalled=$1" >> "$GITHUB_OUTPUT"
  fi
  echo "output: stalled=$1"
  [ "$1" = "false" ]
}

AFTER=$(gh api "repos/${GH_REPO}/pulls/${PR}" --jq '.head.sha')
echo "PR #${PR} head before Claude: ${BEFORE}, after: ${AFTER}"
if [ "$AFTER" != "$BEFORE" ]; then
  echo "The head moved; progress"
  finish false
  exit 0
fi

if gh api "repos/${GH_REPO}/issues/${PR}/labels" --jq '.[].name' | grep -qx 'needs-human-review'; then
  echo "No push, but PR #${PR} is labelled needs-human-review (Claude escalated)"
  finish false
  exit 0
fi

if [ "$KIND" = "review" ]; then
  # No cycle argument: this must never refund a label.
  RECHECK=$(GITHUB_OUTPUT='' bash "$(dirname "$0")/loop-recheck.sh" "$PR" review)
  echo "$RECHECK"
  if grep -qx 'output: work=false' <<<"$RECHECK"; then
    echo "No push, but every CodeRabbit thread is answered; nothing needed changing"
    finish false
    exit 0
  fi
fi

echo "::warning::Claude ended without pushing to PR #${PR} and without escalating (${KIND})"
finish true
