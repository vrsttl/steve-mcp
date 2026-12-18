#!/usr/bin/env bash
# Identity, self-heal and budget guard for the bot PR review loop (.github/workflows/review-loop.yml).
# Mirrors the webshop's triage-guard.sh, minus everything about merging: this loop NEVER merges,
# never enables auto-merge and never approves. The owner merges every PR. See docs/automation.md.
#
# Usage:
#   loop-guard.sh <pr>                        identity + self-heal + combined budget check
#   loop-guard.sh <pr> --increment <counter>  also consume one cycle of <counter>
#   loop-guard.sh <pr> --escalate "<reason>"  add needs-human-review and comment
#
# Counters (label <counter>-cycle-N): review cap 4, ci cap 3, sync cap 2; combined cap 9.
# A bot PR is open, from this repository, and carries LOOP_LABEL or has a head branch matching
# LOOP_BRANCH_RE. A PR labelled needs-human-review is skipped until a human removes the label.
#
# Env: GH_REPO (owner/repo), GH_TOKEN, LOOP_LABEL, LOOP_BRANCH_RE (all required),
#      DRY_RUN=1 (print mutations instead of running them).
# Outputs (to $GITHUB_OUTPUT when set, always echoed): is_loop, skip, reason, head_ref, head_sha, base_ref,
# cycle.
set -euo pipefail

TOTAL_CAP=9

usage() {
  echo "usage: $0 <pr-number> [--increment review|ci|sync] [--escalate <reason>]" >&2
  exit 2
}

cap_for() {
  case "$1" in
    review) echo 4 ;;
    ci) echo 3 ;;
    sync) echo 2 ;;
    *) return 1 ;;
  esac
}

PR="${1:-}"
[[ "$PR" =~ ^[0-9]+$ ]] || usage
shift
INCREMENT=""
ESCALATE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --increment) INCREMENT="${2:-}"; shift 2 || usage ;;
    --escalate) ESCALATE="${2:-}"; shift 2 || usage ;;
    *) usage ;;
  esac
done
if [ -n "$INCREMENT" ]; then
  cap_for "$INCREMENT" >/dev/null || usage
fi
: "${GH_REPO:?GH_REPO must be set (owner/repo)}"
: "${LOOP_LABEL:?LOOP_LABEL must be set}"
: "${LOOP_BRANCH_RE:?LOOP_BRANCH_RE must be set}"
DRY_RUN="${DRY_RUN:-0}"

emit() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "$1=$2" >> "$GITHUB_OUTPUT"
  fi
  echo "output: $1=$2"
}

mutate() {
  if [ "$DRY_RUN" = "1" ]; then
    echo "DRY_RUN: $*"
  else
    "$@"
  fi
}

PR_JSON=$(gh pr view "$PR" --json state,headRefName,headRefOid,baseRefName,isCrossRepository,labels)
STATE=$(jq -r '.state' <<<"$PR_JSON")
HEAD_REF=$(jq -r '.headRefName' <<<"$PR_JSON")
HEAD_SHA=$(jq -r '.headRefOid' <<<"$PR_JSON")
BASE_REF=$(jq -r '.baseRefName' <<<"$PR_JSON")
CROSS=$(jq -r '.isCrossRepository' <<<"$PR_JSON")
LABELS=$(jq -r '.labels[].name' <<<"$PR_JSON")

emit head_ref "$HEAD_REF"
emit head_sha "$HEAD_SHA"
emit base_ref "$BASE_REF"

has_label() {
  grep -qxF "$1" <<<"$LABELS"
}

IS_LOOP=false
if [ "$STATE" = "OPEN" ] && [ "$CROSS" = "false" ]; then
  if has_label "$LOOP_LABEL" || [[ "$HEAD_REF" =~ $LOOP_BRANCH_RE ]]; then
    IS_LOOP=true
  fi
fi
emit is_loop "$IS_LOOP"
if [ "$IS_LOOP" != "true" ]; then
  emit skip true
  emit reason not-loop
  exit 0
fi

mutate gh label create "$LOOP_LABEL" --color "1d76db" --description "Bot PR driven by the review loop" --force
mutate gh label create "needs-human-review" --color "d93f0b" --description "Requires human review" --force

if ! has_label "$LOOP_LABEL"; then
  echo "Self-heal: PR #${PR} (${HEAD_REF}) is a bot PR without the ${LOOP_LABEL} label"
  mutate gh api --silent -X POST "repos/${GH_REPO}/issues/${PR}/labels" -f "labels[]=${LOOP_LABEL}"
fi

if has_label "needs-human-review"; then
  emit skip true
  emit reason needs-human-review
  exit 0
fi

escalate() {
  # $2: the cycle labels to remove as well when a budget ran out (removing only
  # needs-human-review would escalate again on the next run).
  local resume="Remove the \`needs-human-review\` label to resume it."
  if [ -n "${2:-}" ]; then
    resume="To give it a new budget, remove \`needs-human-review\` and the $2 labels."
  fi
  echo "Escalating PR #${PR}: $1"
  mutate gh api --silent -X POST "repos/${GH_REPO}/issues/${PR}/labels" -f "labels[]=needs-human-review"
  mutate gh pr comment "$PR" --body "The review loop stopped and needs a human: $1. ${resume}"
  emit skip true
  emit reason escalated
}

if [ -n "$ESCALATE" ]; then
  escalate "$ESCALATE"
  exit 0
fi

count_cycles() {
  grep -cE "^$1-cycle-[0-9]+$" <<<"$LABELS" || true
}

REVIEW=$(count_cycles review)
CI=$(count_cycles ci)
SYNC=$(count_cycles sync)
TOTAL=$((REVIEW + CI + SYNC))
echo "Budget used on PR #${PR}: review=${REVIEW}/4 ci=${CI}/3 sync=${SYNC}/2 total=${TOTAL}/${TOTAL_CAP}"

if [ -n "$INCREMENT" ]; then
  # Only an attempt that wants a new cycle can exhaust the budget; a plain check (the sweep, a
  # guard's identity read) must not stop a PR while its last reserved attempt is still running.
  if [ "$TOTAL" -ge "$TOTAL_CAP" ]; then
    escalate "combined cycle budget exhausted (${TOTAL}/${TOTAL_CAP})" "\`review-cycle-*\`, \`ci-cycle-*\` and \`sync-cycle-*\`"
    exit 0
  fi
  CAP=$(cap_for "$INCREMENT")
  USED=$(count_cycles "$INCREMENT")
  if [ "$USED" -ge "$CAP" ]; then
    escalate "${INCREMENT} cycle budget exhausted (${USED}/${CAP})" "\`${INCREMENT}-cycle-*\`"
    exit 0
  fi
  # One above the highest existing suffix, so a removed label in the middle is never re-added.
  HIGHEST=$(grep -E "^${INCREMENT}-cycle-[0-9]+$" <<<"$LABELS" | sed -E 's/.*-cycle-//' | sort -n | tail -n 1 || true)
  NEXT=$(( ${HIGHEST:-0} + 1 ))
  LABEL="${INCREMENT}-cycle-${NEXT}"
  mutate gh label create "$LABEL" --color "c2e0c6" --description "Review loop ${INCREMENT} cycle ${NEXT}" --force
  mutate gh api --silent -X POST "repos/${GH_REPO}/issues/${PR}/labels" -f "labels[]=$LABEL"
  emit cycle "$NEXT"
fi

emit skip false
emit reason ok
