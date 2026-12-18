#!/usr/bin/env bash
# Writes one Claude run's turns and cost (total_cost_usd, notional on a subscription token) to
# the job summary, from claude-code-action's execution file (a JSON array of SDK messages;
# NDJSON is tolerated). Never fails the job: a missing or unreadable log is reported as such.
# Only numbers and a plain result word are printed, whatever the log holds.
# Usage: claude-usage.sh <execution-file>   Env: LABEL (heading, default Claude),
#        GITHUB_STEP_SUMMARY (stdout when unset).
# Output: `output: turns=<n>` and `output: cost_usd=<usd>` (empty when unknown).
set -uo pipefail

FILE="${1:-}"
if [ "$#" -lt 1 ]; then
  echo "usage: $0 <execution-file>" >&2
  exit 2
fi
LABEL="${LABEL:-Claude}"

# Appends to the job summary, or writes to fd 1 (never opens /dev/stdout: on Linux that fails
# when stdout is a socket, as under Node's child_process).
emit() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then cat >> "$GITHUB_STEP_SUMMARY"; else cat; fi
}

RESULT=""
if [ -f "$FILE" ]; then
  RESULT=$(jq -cs '[flatten(1)[] | objects | select(.type == "result")] | last // empty' "$FILE" 2>/dev/null || true)
fi

if [ -z "$RESULT" ]; then
  printf '### Claude usage: %s\n\nNo result message (Claude did not finish or wrote no log).\n' "$LABEL" | emit
  echo "output: turns="
  echo "output: cost_usd="
  exit 0
fi

TURNS=$(jq -r 'if (.num_turns | type) == "number" then (.num_turns | floor | tostring) else "n/a" end' <<<"$RESULT")
COST=$(jq -r 'if (.total_cost_usd | type) == "number" then .total_cost_usd else "n/a" end' <<<"$RESULT")
if [ "$COST" != "n/a" ]; then COST=$(LC_ALL=C printf '%.4f' "$COST"); fi
KIND=$(jq -r '.subtype // "" | if test("^[a-z_]{1,40}$") then . else "unknown" end' <<<"$RESULT")

printf '### Claude usage: %s\n\n| Turns | Cost (USD) | Result |\n| --- | --- | --- |\n| %s | %s | %s |\n' \
  "$LABEL" "$TURNS" "$COST" "$KIND" | emit
[ "$TURNS" = "n/a" ] && TURNS=""
[ "$COST" = "n/a" ] && COST=""
echo "output: turns=${TURNS}"
echo "output: cost_usd=${COST}"
