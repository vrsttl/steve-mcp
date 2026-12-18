#!/usr/bin/env bash
# Re-check that a review-loop fix still has work to do (mirrors the webshop's triage-recheck.sh).
#
# Usage: loop-recheck.sh <pr> review|conflict|ci [cycle]
#   review    unresolved CodeRabbit threads whose latest comment is still CodeRabbit's
#   conflict  mergeStateStatus is DIRTY
#   ci        the PR head is still EXPECTED_SHA (the commit whose CI run failed) and, with RUN_ID,
#             that run's latest attempt did not pass meanwhile (a rerun uses the same SHA)
#
# Guards and fix jobs share the loop-pr-<N> queue, so a guard for event B can run before the fix
# for event A. Fix jobs call this right before Claude: with no work left, pass the cycle the guard
# consumed and its <counter>-cycle-<cycle> label is removed again (refund).
#
# Env: GH_REPO (owner/repo, required), GH_TOKEN, EXPECTED_SHA and RUN_ID (ci only), THREADS_OUT (review only:
#      write the actionable threads as JSON lines to this file), DRY_RUN=1.
# Output (to $GITHUB_OUTPUT when set, always echoed): work=true|false.
set -euo pipefail

PR="${1:-}"
KIND="${2:-}"
CYCLE="${3:-}"
if ! [[ "$PR" =~ ^[0-9]+$ ]] || [[ ! "$KIND" =~ ^(review|conflict|ci)$ ]] \
  || { [ -n "$CYCLE" ] && ! [[ "$CYCLE" =~ ^[0-9]+$ ]]; }; then
  echo "usage: $0 <pr-number> review|conflict|ci [cycle]" >&2
  exit 2
fi
: "${GH_REPO:?GH_REPO must be set (owner/repo)}"
DRY_RUN="${DRY_RUN:-0}"

WORK=false
case "$KIND" in
  review)
    # Every page of threads (cursor pagination), so thread 101 is never missed.
    # shellcheck disable=SC2016  # GraphQL variables, not shell expansions
    THREADS=$(gh api graphql --paginate -F owner="${GH_REPO%/*}" -F name="${GH_REPO#*/}" -F pr="$PR" -f query='
      query($owner: String!, $name: String!, $pr: Int!, $endCursor: String) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $pr) {
            reviewThreads(first: 100, after: $endCursor) {
              pageInfo { hasNextPage endCursor }
              nodes {
                isResolved
                path
                line
                opener: comments(first: 1) { nodes { fullDatabaseId author { login } body } }
                latest: comments(last: 1) { nodes { author { login } body } }
              }
            }
          }
        }
      }' --jq '.data.repository.pullRequest.reviewThreads.nodes[]
                | select(.isResolved | not)
                | select((.opener.nodes[0].author.login // "") | startswith("coderabbitai"))
                | select((.latest.nodes[0].author.login // "") | startswith("coderabbitai"))
                | {comment_id: (.opener.nodes[0].fullDatabaseId | tonumber), path, line,
                   comment: .opener.nodes[0].body, latest: .latest.nodes[0].body} | @json')
    N=$(grep -c . <<<"$THREADS" || true)
    echo "Unanswered unresolved CodeRabbit threads on PR #${PR}: ${N}"
    # THREADS_OUT: one JSON object per actionable thread, for the review fix prompt.
    if [ -n "${THREADS_OUT:-}" ]; then
      grep . <<<"$THREADS" > "$THREADS_OUT" || true
    fi
    [ "$N" != "0" ] && WORK=true
    COUNTER=review
    ;;
  conflict)
    STATE=UNKNOWN
    for _ in 1 2 3; do
      STATE=$(gh pr view "$PR" --json mergeStateStatus --jq '.mergeStateStatus')
      [ "$STATE" != "UNKNOWN" ] && break
      sleep 5
    done
    echo "mergeStateStatus of PR #${PR}: ${STATE}"
    [ "$STATE" = "DIRTY" ] && WORK=true
    COUNTER=sync
    ;;
  ci)
    : "${EXPECTED_SHA:?EXPECTED_SHA must be set for ci}"
    SHA=$(gh pr view "$PR" --json headRefOid --jq '.headRefOid')
    echo "PR #${PR} head ${SHA}, failed CI run was for ${EXPECTED_SHA}"
    [ "$SHA" = "$EXPECTED_SHA" ] && WORK=true
    if [ "$WORK" = "true" ] && [ -n "${RUN_ID:-}" ]; then
      LATEST=$(gh api "repos/${GH_REPO}/actions/runs/${RUN_ID}" --jq '.conclusion // ""')
      echo "Latest attempt of run ${RUN_ID}: ${LATEST:-in progress}"
      if [ "$LATEST" = "success" ]; then WORK=false; fi
    fi
    COUNTER=ci
    ;;
esac

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "work=${WORK}" >> "$GITHUB_OUTPUT"
fi
echo "output: work=${WORK}"

if [ "$WORK" = "false" ] && [ -n "$CYCLE" ]; then
  LABEL="${COUNTER}-cycle-${CYCLE}"
  echo "Nothing left to do; refunding ${LABEL} on PR #${PR}"
  if [ "$DRY_RUN" = "1" ]; then
    echo "DRY_RUN: gh api -X DELETE repos/${GH_REPO}/issues/${PR}/labels/${LABEL}"
  else
    gh api --silent -X DELETE "repos/${GH_REPO}/issues/${PR}/labels/${LABEL}" || echo "::warning::Could not remove ${LABEL} from PR #${PR}"
  fi
fi
