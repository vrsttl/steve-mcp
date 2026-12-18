#!/usr/bin/env bash
# Makes bot-authored text safe to post: replaces every value listed in REDACT_VALUES
# (newline-separated, values of 6+ characters, for example sandbox credentials) with [redacted],
# neutralises @mentions with a zero-width space, then caps the result at <max-bytes>.
# Usage: clean-text.sh <file> <max-bytes>   (writes to stdout)
set -euo pipefail
FILE="${1:-}"
MAX="${2:-}"
if [ ! -f "$FILE" ] || ! [[ "$MAX" =~ ^[0-9]+$ ]]; then
  echo "usage: $0 <file> <max-bytes>" >&2
  exit 2
fi
# Redact before capping, so a cut can never leave part of a secret behind.
MAX="$MAX" REDACT_VALUES="${REDACT_VALUES:-}" perl -0777 -ne '
  my @v = grep { length($_) >= 6 } map { s/^\s+|\s+$//gr } split /\n/, ($ENV{REDACT_VALUES} // "");
  for my $x (@v) { s/\Q$x\E/[redacted]/g }
  s/@(?=[A-Za-z0-9])/@\xe2\x80\x8b/g;
  my $o = substr($_, 0, $ENV{MAX});
  # Never end on half a UTF-8 character: drop at most three bytes of a cut sequence.
  for (1 .. 3) { my $t = $o; last if utf8::decode($t); chop $o; }
  print $o;' "$FILE"
