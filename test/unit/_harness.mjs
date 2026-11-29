// Shared harness for the unit suites under test/unit/.
//
// Each file owns one module and is meant to be runnable on its own:
//   node test/unit/paper.mjs
// and through the batch runner:
//   bash scripts/test-unit.sh
//
// The goal is white-box coverage: every exported function gets at least one
// normal path and one edge/failure path. Keep fixtures local to the test so a
// failure names the behaviour, not the file.
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function suite(name) {
  const checks = []
  let failures = 0

  function test(label, fn) {
    checks.push({ label, fn })
  }

  /** A throwaway directory, unique per call, cleaned by the OS. */
  function dir(prefix = 'lbt-unit') {
    return mkdtempSync(join(tmpdir(), `${prefix}-`))
  }

  /** Write a JSON fixture and return its path. */
  function json(name, value, base = dir()) {
    const path = join(base, name)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, JSON.stringify(value, null, 2))
    return path
  }

  async function run() {
    for (const check of checks) {
      try {
        await check.fn()
        console.log(`ok   ${check.label}`)
      } catch (error) {
        failures += 1
        console.error(`FAIL ${check.label}`)
        console.error(String(error?.stack || error).split('\n').slice(0, 8).join('\n'))
      }
    }
    if (failures) {
      console.error(`\n${failures}/${checks.length} ${name} checks failed`)
      process.exit(1)
    }
    console.log(`\n${checks.length} ${name} checks passed`)
  }

  return { test, dir, json, run }
}
