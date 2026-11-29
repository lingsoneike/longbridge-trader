#!/usr/bin/env bash
# Run every black-box suite, one process per file.
#
# These suites boot the plugin behind a real HTTP listener or through the tool
# definitions, rewriting USERPROFILE to a temp home. One process per file keeps
# the profile, mode, and module caches from leaking between suites.
set -u

cd "$(dirname "$0")/.." || exit 1

shopt -s nullglob
files=(test/blackbox/*.mjs)
status=0
total=0
for file in "${files[@]}"; do
  case "$file" in
    */_*.mjs) continue ;;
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
  echo "no black-box suites found in test/blackbox/"
  exit 1
fi

if [ $status -ne 0 ]; then
  echo "\nblack-box suites: FAILED"
else
  echo "\nblack-box suites: $total files passed"
fi
exit $status
