#!/usr/bin/env bash
# Trusted second half of a review-loop fix (the publisher job, after publish-candidate pushed or
# refused the commits). Claude holds no write credential; it leaves files in <out-dir>:
#   replies/<comment_id>.md  reply to a CodeRabbit thread (review only; posted only when the id
#                            is an actionable CodeRabbit thread on this PR right now)
#   comment.md               one PR comment (summary of what changed)
#   escalate.md              first line = why a human is needed -> needs-human-review
# All posted text is size-capped, @mentions are neutralised, and every value listed in
# REDACT_VALUES (newline-separated, for example the sandbox credentials) is replaced.
#
# Then decides progress: pushed commits, an escalation, or (review) no actionable thread left
# -> progress; otherwise the attempt stalled.
#
# Usage: loop-post.sh <pr> review|ci|conflict <out-dir> <pushed true|false>
# Env: GH_REPO, GH_TOKEN (bot PAT), REDACT_VALUES, DRY_RUN=1.
# Output (to $GITHUB_OUTPUT when set, always echoed): replies=N, failed_posts=N,
#   escalated=true|false, stalled=true|false. A failed post is counted and the rest still runs.
#   Exit 1 when stalled, 2 on usage.
set -euo pipefail

PR="${1:-}"
KIND="${2:-}"
OUT="${3:-}"
PUSHED="${4:-}"
if ! [[ "$PR" =~ ^[0-9]+$ ]] || [[ ! "$KIND" =~ ^(review|ci|conflict)$ ]] || [ -z "$OUT" ] \
  || [[ ! "$PUSHED" =~ ^(true|false)$ ]]; then
  echo "usage: $0 <pr-number> review|ci|conflict <out-dir> <pushed true|false>" >&2
  exit 2
fi
: "${GH_REPO:?GH_REPO must be set (owner/repo)}"
DRY_RUN="${DRY_RUN:-0}"
HERE="$(dirname "$0")"
TMP="$(mktemp -d)"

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

# Cap, redact, neutralise mentions.
clean() {
  bash "$HERE/clean-text.sh" "$1" "$2"
}

# --- replies (review only) -------------------------------------------------------------
REPLIES=0
FAILED=0
if [ "$KIND" = "review" ] && [ -d "$OUT/replies" ]; then
  THREADS="$TMP/threads.jsonl"
  if ! GITHUB_OUTPUT='' THREADS_OUT="$THREADS" bash "$HERE/loop-recheck.sh" "$PR" review >/dev/null; then
    echo "::warning::Could not read the CodeRabbit threads; posting no replies this time"
    : > "$THREADS"
    FAILED=$((FAILED + 1))
  fi
  for f in "$OUT"/replies/*.md; do
    [ -f "$f" ] || continue
    ID="$(basename "$f" .md)"
    if ! [[ "$ID" =~ ^[0-9]+$ ]] || ! jq -e --argjson id "$ID" 'select(.comment_id == $id)' "$THREADS" >/dev/null 2>&1; then
      echo "::warning::Skipping reply ${ID}: not an actionable CodeRabbit thread on PR #${PR}"
      continue
    fi
    clean "$f" 20000 > "$TMP/reply.md"
    if mutate gh api --silent "repos/${GH_REPO}/pulls/${PR}/comments/${ID}/replies" -F "body=@${TMP}/reply.md"; then
      REPLIES=$((REPLIES + 1))
    else
      echo "::warning::Posting the reply to ${ID} failed"
      FAILED=$((FAILED + 1))
    fi
  done
fi
emit replies "$REPLIES"

# --- PR comment ------------------------------------------------------------------------
if [ -s "$OUT/comment.md" ]; then
  clean "$OUT/comment.md" 20000 > "$TMP/comment.md"
  if ! mutate gh pr comment "$PR" --body-file "$TMP/comment.md"; then
    echo "::warning::Posting the PR comment failed"
    FAILED=$((FAILED + 1))
  fi
fi
emit failed_posts "$FAILED"

# --- escalation ------------------------------------------------------------------------
ESCALATED=false
if [ -s "$OUT/escalate.md" ]; then
  REASON=$(head -n 1 "$OUT/escalate.md" > "$TMP/reason" && clean "$TMP/reason" 300 | tr -d '\r`' | tr -s '[:space:]' ' ')
  bash "$HERE/loop-guard.sh" "$PR" --escalate "Claude asked for a human: ${REASON:-no reason given}"
  ESCALATED=true
fi
emit escalated "$ESCALATED"

# --- progress --------------------------------------------------------------------------
if [ "$PUSHED" = "true" ] || [ "$ESCALATED" = "true" ]; then
  emit stalled false
  exit 0
fi
if [ "$KIND" = "review" ]; then
  RECHECK=$(GITHUB_OUTPUT='' bash "$HERE/loop-recheck.sh" "$PR" review) || RECHECK=''
  if grep -qx 'output: work=false' <<<"$RECHECK"; then
    echo "No push, but no actionable CodeRabbit thread is left"
    emit stalled false
    exit 0
  fi
fi
echo "::warning::The ${KIND} attempt on PR #${PR} pushed nothing and did not escalate"
emit stalled true
exit 1
