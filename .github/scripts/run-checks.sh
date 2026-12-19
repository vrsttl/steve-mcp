#!/usr/bin/env bash
# Runs deterministic checks in order (no AI), stops at the first failure and names it. Every
# check's output goes to stdout and to <log-file>, so a Claude step that only starts on failure
# can read exactly what failed instead of exploring the repository.
# Usage: run-checks.sh <log-file> <command> [<command>...]   (each command runs with bash -c)
# Output: `output: failed=<command>` (empty when all passed), also to $GITHUB_OUTPUT when set.
# Exit: 0 all passed, 1 a check failed, 2 usage.
set -uo pipefail

LOG="${1:-}"
if [ -z "$LOG" ] || [ "$#" -lt 2 ]; then
  echo "usage: $0 <log-file> <command> [<command>...]" >&2
  exit 2
fi
shift
mkdir -p "$(dirname "$LOG")"
: > "$LOG"

report() {
  echo "output: failed=$1"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "failed=$1" >> "$GITHUB_OUTPUT"; fi
}

for CMD in "$@"; do
  echo "\$ ${CMD}" >> "$LOG"
  bash -c "$CMD" 2>&1 | tee -a "$LOG"
  STATUS=${PIPESTATUS[0]}
  if [ "$STATUS" -ne 0 ]; then
    echo "FAILED (exit ${STATUS}): ${CMD}" | tee -a "$LOG"
    report "$CMD"
    exit 1
  fi
done
report ""
