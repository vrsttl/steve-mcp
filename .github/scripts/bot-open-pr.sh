#!/usr/bin/env bash
# Opens the PR for a bot branch (spec update, contract fix). Mirrors the webshop's
# triage-open-pr.sh: workflows run it from the trusted commit
# (`git show "$GITHUB_SHA":.github/scripts/bot-open-pr.sh | bash -s -- ...`), never from the
# workspace Claude could have edited. It NEVER merges and never enables auto-merge.
#
# Usage: bot-open-pr.sh --branch <b> --title <t> --body-file <f> --label <l> [--label <l>...] [--base main]
#
# - an open PR for the branch already exists -> only add the labels
# - the branch already had a closed or merged PR -> do nothing (no second PR for a branch)
# - the branch has no commits ahead of the base -> do nothing
# - otherwise -> create the PR with the labels
#
# Env: GH_REPO (owner/repo, required), GH_TOKEN (bot PAT, so CI and CodeRabbit run on the PR),
#      DRY_RUN=1 (print mutations instead of running them).
# Output (to $GITHUB_OUTPUT when set, always echoed): pr=<number or empty>.
set -euo pipefail

BRANCH=""
TITLE=""
BODY_FILE=""
BASE="main"
LABELS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --branch) BRANCH="${2:-}"; shift 2 ;;
    --title) TITLE="${2:-}"; shift 2 ;;
    --body-file) BODY_FILE="${2:-}"; shift 2 ;;
    --label) LABELS+=("${2:-}"); shift 2 ;;
    --base) BASE="${2:-}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
if [ -z "$BRANCH" ] || [ -z "$TITLE" ] || [ ! -f "$BODY_FILE" ] || [ "${#LABELS[@]}" -eq 0 ]; then
  echo "usage: $0 --branch <b> --title <t> --body-file <f> --label <l> [--label <l>...] [--base main]" >&2
  exit 2
fi
: "${GH_REPO:?GH_REPO must be set (owner/repo)}"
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

for L in "${LABELS[@]}"; do
  mutate gh label create "$L" --force --color "1d76db" >/dev/null
done

PRS=$(gh pr list --head "$BRANCH" --state all --limit 100 --json number,state,isCrossRepository \
  --jq '[.[] | select(.isCrossRepository | not)]')
OPEN=$(jq -r '[.[] | select(.state == "OPEN")][0].number // empty' <<<"$PRS")
if [ -n "$OPEN" ]; then
  echo "PR #${OPEN} already exists for ${BRANCH}; adding labels"
  for L in "${LABELS[@]}"; do
    mutate gh api --silent -X POST "repos/${GH_REPO}/issues/${OPEN}/labels" -f "labels[]=${L}"
  done
  emit pr "$OPEN"
  exit 0
fi
if [ "$(jq 'length' <<<"$PRS")" -gt 0 ]; then
  echo "${BRANCH} already had a closed or merged PR; not opening another one"
  emit pr ""
  exit 0
fi
AHEAD=$(gh api "repos/${GH_REPO}/compare/${BASE}...${BRANCH}" --jq '.ahead_by')
if [ "${AHEAD:-0}" -eq 0 ]; then
  echo "${BRANCH} has no commits ahead of ${BASE}; nothing to propose"
  emit pr ""
  exit 0
fi

LABEL_ARGS=()
for L in "${LABELS[@]}"; do
  LABEL_ARGS+=(--label "$L")
done
if [ "$DRY_RUN" = "1" ]; then
  echo "DRY_RUN: gh pr create --head ${BRANCH} --base ${BASE} --title ${TITLE} ${LABEL_ARGS[*]}"
  emit pr ""
  exit 0
fi
URL=$(gh pr create --head "$BRANCH" --base "$BASE" --title "$TITLE" --body-file "$BODY_FILE" "${LABEL_ARGS[@]}")
echo "Opened ${URL}"
emit pr "$(grep -oE '[0-9]+$' <<<"$URL")"
