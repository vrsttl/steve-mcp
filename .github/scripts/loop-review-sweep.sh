#!/usr/bin/env bash
# branch-sync step for one bot PR (mirrors the webshop's triage-review-sweep.sh):
#   1. unanswered CodeRabbit threads and no review run queued or running for this PR
#      -> dispatch `review-loop.yml -f mode=review -f pr=<N>` (budgeted by the dispatch guard);
#   2. CodeRabbit has not reviewed the current head 30 minutes after it was pushed (it skipped
#      the head or hit its rate limit, about 4 reviews per hour) -> post `@coderabbitai review`,
#      at most ONCE PER HOUR FOR THE WHOLE REPOSITORY (any such comment in the last 60 minutes,
#      on any PR, blocks it). Never `resolve`, never `approve`.
# The caller has run loop-guard.sh: the PR is a bot PR without needs-human-review.
#
# Usage: loop-review-sweep.sh <pr>
# Env: GH_REPO (owner/repo, required), GH_TOKEN (bot PAT: the re-trigger comment must come from
#      a user CodeRabbit listens to), DISPATCH_TOKEN (listing runs and dispatching, defaults to
#      GH_TOKEN), NOW_EPOCH (tests), DRY_RUN=1 (print mutations instead of running them).
# Output (always echoed): review_dispatch=dispatched|in-flight|no-work,
#                         coderabbit_retrigger=posted|reviewed|recent-push|rate-limited.
set -euo pipefail

PR="${1:-}"
if ! [[ "$PR" =~ ^[0-9]+$ ]]; then
  echo "usage: $0 <pr-number>" >&2
  exit 2
fi
: "${GH_REPO:?GH_REPO must be set (owner/repo)}"
DISPATCH_TOKEN="${DISPATCH_TOKEN:-${GH_TOKEN:-}}"
DRY_RUN="${DRY_RUN:-0}"
NOW="${NOW_EPOCH:-$(date +%s)}"
RETRIGGER_BODY='@coderabbitai review'

to_epoch() {
  # GitHub timestamps are UTC ISO 8601 (2026-12-18T10:00:00Z).
  date -u -d "$1" +%s 2>/dev/null || date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$1" +%s
}
iso() {
  date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ
}

# --- 1. unanswered threads -> dispatch the review handler ---------------------------------
RECHECK=$(GITHUB_OUTPUT='' bash "$(dirname "$0")/loop-recheck.sh" "$PR" review)
echo "$RECHECK"
if grep -qx 'output: work=true' <<<"$RECHECK"; then
  HEAD_REF=$(gh pr view "$PR" --json headRefName --jq '.headRefName')
  IN_FLIGHT=0
  for STATUS in queued in_progress waiting pending requested; do
    N=$(GH_TOKEN="$DISPATCH_TOKEN" gh api --paginate \
        "repos/${GH_REPO}/actions/workflows/review-loop.yml/runs?status=${STATUS}&per_page=100" \
      | jq -s --argjson pr "$PR" --arg ref "$HEAD_REF" '[.[].workflow_runs[]
          | select((.event == "pull_request_review"
                    and (((.pull_requests // []) | map(.number) | index($pr)) != null
                         or .head_branch == $ref))
                   or (.event == "workflow_dispatch"
                       and .display_title == "Review loop review PR #\($pr)"))] | length')
    IN_FLIGHT=$((IN_FLIGHT + N))
  done
  if [ "$IN_FLIGHT" -gt 0 ]; then
    echo "A review run for PR #${PR} is already queued or running (${IN_FLIGHT}); not dispatching"
    echo "output: review_dispatch=in-flight"
  else
    if [ "$DRY_RUN" = "1" ]; then
      echo "DRY_RUN: gh workflow run review-loop.yml --ref main -f mode=review -f pr=${PR}"
    else
      GH_TOKEN="$DISPATCH_TOKEN" gh workflow run review-loop.yml --ref main -f mode=review -f pr="$PR"
    fi
    echo "output: review_dispatch=dispatched"
  fi
else
  echo "output: review_dispatch=no-work"
fi

# --- 2. CodeRabbit never reviewed the head -> one re-trigger per hour, repository-wide -----
HEAD_SHA=$(gh pr view "$PR" --json headRefOid --jq '.headRefOid')
REVIEWED=$(gh api --paginate "repos/${GH_REPO}/pulls/${PR}/reviews?per_page=100" \
  | jq -s --arg sha "$HEAD_SHA" '[.[][] | select((.user.login | startswith("coderabbitai")) and .commit_id == $sha)] | length')
if [ "$REVIEWED" -gt 0 ]; then
  echo "output: coderabbit_retrigger=reviewed"
  exit 0
fi
# The commit date says when the commit was made, not when it reached the branch. The first
# workflow run for the head (CI runs on every push) is when GitHub saw it.
PUSHED=$(GH_TOKEN="$DISPATCH_TOKEN" gh api "repos/${GH_REPO}/actions/runs?head_sha=${HEAD_SHA}&per_page=100" \
  --jq '[.workflow_runs[].created_at] | min // ""')
if [ -z "$PUSHED" ] || [ $(( NOW - $(to_epoch "$PUSHED") )) -lt 1800 ]; then
  echo "Head ${HEAD_SHA} was pushed less than 30 minutes ago; CodeRabbit may still be reviewing"
  echo "output: coderabbit_retrigger=recent-push"
  exit 0
fi
SINCE=$(iso $(( NOW - 3600 )))
RECENT=$(gh api --paginate "repos/${GH_REPO}/issues/comments?since=${SINCE}&per_page=100" \
  | jq -s --arg body "$RETRIGGER_BODY" --arg since "$SINCE" \
      '[.[][] | select((.body | ltrimstr(" ") | startswith($body)) and .created_at >= $since)] | length')
if [ "$RECENT" -gt 0 ]; then
  echo "A CodeRabbit re-trigger was posted in this repository in the last hour; waiting"
  echo "output: coderabbit_retrigger=rate-limited"
  exit 0
fi
if [ "$DRY_RUN" = "1" ]; then
  echo "DRY_RUN: gh pr comment ${PR} --body '${RETRIGGER_BODY}'"
else
  gh pr comment "$PR" --body "$RETRIGGER_BODY"
fi
echo "output: coderabbit_retrigger=posted"
