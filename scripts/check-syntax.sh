#!/usr/bin/env bash
# Parse every shipped source file. A syntax error in a module that a unit test
# does not import (a rare code path, a script) would otherwise ship silently.
set -u
cd "$(dirname "$0")/.." || exit 1

fail=0
count=0
while IFS= read -r file; do
  count=$((count + 1))
  if ! node --check "$file" >/tmp/lbt-check.err 2>&1; then
    echo "FAIL $file"
    sed -n '1,5p' /tmp/lbt-check.err
    fail=$((fail + 1))
  fi
done < <(find index.js lib scripts test -type f \( -name '*.js' -o -name '*.mjs' \) \
  ! -path '*/node_modules/*' ! -path '*/coverage/*' ! -path '*/test/blackbox/tmp/*' | sort)

if [ "$fail" -ne 0 ]; then
  echo "syntax: $fail/$count files failed"
  exit 1
fi
echo "ok   syntax: $count files parsed"
