#!/usr/bin/env bash
# Run every white-box unit suite, one process per file.
#
# One process per file matters: several modules read env vars (USERPROFILE,
# NODE_ENV) and caches module-level state; sharing a process would let one suite
# decide another suite's defaults.
set -u

cd "$(dirname "$0")/.." || exit 1

shopt -s nullglob
files=(test/unit/*.mjs)
status=0
total=0
for file in "${files[@]}"; do
  case "$file" in
    */_harness.mjs) continue ;;
  esac
  total=$((total + 1))
  output=$(node "$file" 2>&1)
  code=$?
  if [ $code -ne 0 ]; then
    echo "FAIL $file"
    echo "$output" | tail -30
    status=1
  else
    echo "ok   $file ($(echo "$output" | grep -cE '^ok ' || true) checks)"
  fi
done

if [ $total -eq 0 ]; then
  echo "no unit suites found in test/unit/"
  exit 1
fi

if [ $status -ne 0 ]; then
  echo "\nunit suites: FAILED"
else
  echo "\nunit suites: $total files passed"
fi
exit $status
