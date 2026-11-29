#!/usr/bin/env bash
# Run every suite with V8 coverage on, then report line coverage.
#
# Why a shell loop instead of a node orchestrator: NODE_V8_COVERAGE is read when
# a process starts, so it has to be in the environment before each `node` runs.
# Keeping each suite in its own process also preserves isolation — some suites
# rewrite USERPROFILE and import index.js with different mode settings.
set -u

cd "$(dirname "$0")/.." || exit 1

RAW=coverage/.raw
rm -rf "$RAW"
mkdir -p "$RAW"

UNIT=$(ls test/unit/*.mjs 2>/dev/null | grep -v "_harness.mjs" | tr '\n' ' ')
SUITES=${LBT_COVERAGE_SUITES:-"$UNIT test/load.mjs test/smoke.mjs test/gates.mjs test/render.mjs test/panel.mjs test/modes.mjs test/flow.mjs test/broker.mjs test/blackbox/http.mjs test/blackbox/tools.mjs test/blackbox/fields.mjs test/blackbox/directives.mjs test/blackbox/protections.mjs test/blackbox/lifecycle.mjs test/blackbox/venue.mjs test/blackbox/live.mjs test/blackbox/routes.mjs test/blackbox/admin.mjs test/blackbox/watchdog-run.mjs test/blackbox/errors.mjs test/blackbox/market-open.mjs test/blackbox/exposure.mjs test/parity.mjs test/fuzz.mjs test/replay.mjs"}

status=0
for suite in $SUITES; do
  start=$(date +%s)
  NODE_V8_COVERAGE="$RAW" node "$suite" >/tmp/lbt-coverage-suite.log 2>&1
  code=$?
  seconds=$(( $(date +%s) - start ))
  if [ $code -ne 0 ]; then
    echo "FAIL $suite (${seconds}s)"
    tail -20 /tmp/lbt-coverage-suite.log
    status=1
  else
    echo "ok   $suite (${seconds}s)"
  fi
done

node scripts/coverage.mjs --report
exit $status
