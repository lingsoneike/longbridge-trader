// Coverage reporting without adding a dependency.
//
// Node writes raw V8 coverage when NODE_V8_COVERAGE points at a directory, but
// only at process start — so the suites must be launched by the shell runner
// (scripts/coverage.sh) rather than spawned from here. This file only reads
// coverage/.raw/*.json and turns it into line coverage.
//
//   bash scripts/coverage.sh            # run suites, measure, print table
//   node scripts/coverage.mjs           # re-report the last measurement
//   node scripts/coverage.mjs --report  # also write coverage/coverage.{md,json}
//
// Method: NODE_V8_COVERAGE reports nested ranges (a function's range sits inside
// its parent's), each with a call count. A line counts as covered when the
// innermost range covering it ran at least once. Marking every line of a range
// with count>0 would make whole files 100%: the module's outer range runs even
// when most functions inside it never do.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const args = new Set(process.argv.slice(2))
const silent = args.has('--silent')
const wantReport = args.has('--report')

const rawDir = join(root, 'coverage', '.raw')
let rawFiles = []
try {
  rawFiles = readdirSync(rawDir).filter((name) => name.endsWith('.json'))
} catch {
  console.error(`no raw coverage in ${relative(root, rawDir).replace(/\\/g, '/')} — run: bash scripts/coverage.sh`)
  process.exit(1)
}

const files = new Map() // canonical url -> { text, starts, url }
// Windows URLs can differ only by drive-letter case (`file:///C:` vs `file:///c:`)
// depending on how the process was started. Treating those as two files split
// one module's ranges and made a 100% module read as 84%.
const canon = (url) => {
  const base = String(url).split(/[?#]/)[0]
  return process.platform === 'win32' ? base.toLowerCase() : base
}

// V8 reports offsets in UTF-16 code units, not UTF-8 bytes. Indexing a byte
// buffer made every line after a multi-byte character drift, which mis-attributed
// lines in files with Chinese comments (paper.js read 97.3% instead of 99.1%).
function loadFile(url, path) {
  const key = canon(url)
  if (!files.has(key)) {
    const text = readFileSync(path, 'utf8')
    const starts = [0]
    for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) starts.push(i + 1)
    files.set(key, { text, starts, url })
  }
  return files.get(key)
}

function lineAt(starts, offset) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low + 1
}

const perDump = [] // one entry per (dump file, script): { url, list }
const pluginPrefixes = [root + '\\', root + '/', root]
const testDir = join(root, 'test')

for (const name of rawFiles) {
  let payload
  try {
    payload = JSON.parse(readFileSync(join(rawDir, name), 'utf8'))
  } catch {
    continue
  }
  for (const script of payload.result || []) {
    const url = String(script.url || '')
    if (!url.startsWith('file://')) continue
    let path
    try {
      path = fileURLToPath(url)
    } catch {
      continue
    }
    if (!pluginPrefixes.some((prefix) => path.startsWith(prefix))) continue
    if (!/\.(m?js)$/.test(path)) continue
    if (path.startsWith(testDir)) continue // tests are not the subject
    try {
      loadFile(url, path)
    } catch {
      continue
    }
    const list = []
    for (const fn of script.functions || []) {
      for (const range of fn.ranges || []) {
        if (range.endOffset > range.startOffset) list.push({ start: range.startOffset, end: range.endOffset, count: range.count })
      }
    }
    if (list.length) perDump.push({ url, list })
  }
}

// Ranges are properly nested, so the innermost range covering an offset is the
// closest one starting at or before it that still extends past it.
function sortRanges(list) {
  list.sort((a, b) => a.start - b.start || b.end - a.end)
  return list
}

function innermost(list, offset) {
  let low = 0
  let high = list.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (list[mid].start <= offset) low = mid + 1
    else high = mid
  }
  // Ranges that start at the same offset are ambiguous: V8 sometimes emits the
  // same block with a different end offset in different processes. Taking the
  // first (shortest) one made an executed broker branch read as uncovered.
  let best = null
  for (let i = low - 1; i >= 0; i -= 1) {
    const range = list[i]
    if (range.end <= offset) continue
    if (!best) {
      best = range
      continue
    }
    if (range.start !== best.start) break // same-start group exhausted
    if (range.count > best.count) best = range
  }
  return best
}

// Compute coverage per dump, then union the covered lines. Merging raw ranges
// from different processes does not work: V8 may split the same source into
// different block shapes (e.g. an if-block ending at 672 in one run, 706 in
// another), and a zero-count block from one run then shadows a covered line
// from another. Per-dump attribution keeps each run internally consistent.
const lineState = new Map() // canonical path -> Map(line -> covered)
for (const { url, list } of perDump) {
  const path = canon(url)
  const file = files.get(path)
  if (!file) continue
  if (!lineState.has(path)) lineState.set(path, new Map())
  const perLine = lineState.get(path)
  const sorted = sortRanges(list)
  for (const range of sorted) {
    const firstLine = lineAt(file.starts, range.start)
    const lastLine = lineAt(file.starts, Math.max(range.start, range.end - 1))
    for (let line = firstLine; line <= lastLine; line += 1) {
      const begin = file.starts[line - 1]
      const end = line + 1 <= file.starts.length ? file.starts[line] : file.text.length
      const chunk = file.text.slice(begin, end)
      if (!chunk.trim()) continue
      const offset = begin + (chunk.length - chunk.trimStart().length)
      const owner = innermost(sorted, offset)
      if (!owner) continue
      perLine.set(line, (perLine.get(line) || false) || owner.count > 0)
    }
  }
}

const rows = []
for (const [path, perLine] of lineState) {
  const file = files.get(path)
  if (!file) continue
  let total = 0
  let hit = 0
  for (const covered of perLine.values()) {
    total += 1
    if (covered) hit += 1
  }
  rows.push({ file: relative(root, fileURLToPath(file.url)).replace(/\\/g, '/'), total, hit, pct: total ? (hit / total) * 100 : 100 })
}

rows.sort((a, b) => a.pct - b.pct || b.total - a.total)
const sumTotal = rows.reduce((sum, row) => sum + row.total, 0)
const sumHit = rows.reduce((sum, row) => sum + row.hit, 0)
const overall = sumTotal ? (sumHit / sumTotal) * 100 : 100
// First-party coverage excludes the vendored Longbridge SDK glue: it is
// third-party code we only re-export, and holding our tests to its line count
// would reward testing the SDK instead of the plugin. The gate uses this number.
const ownRows = rows.filter((row) => !row.file.startsWith('vendor/'))
const ownTotal = ownRows.reduce((sum, row) => sum + row.total, 0)
const ownHit = ownRows.reduce((sum, row) => sum + row.hit, 0)
const own = ownTotal ? (ownHit / ownTotal) * 100 : 100

if (!silent) {
  const width = Math.max(...rows.map((row) => row.file.length), 4)
  console.log(`\n  ${'file'.padEnd(width)}  covered        lines`)
  for (const row of rows) {
    const bar = '#'.repeat(Math.round(row.pct / 5)).padEnd(20, '.')
    console.log(
      `  ${row.file.padEnd(width)}  ${row.pct.toFixed(1).padStart(5)}%  ${String(row.hit).padStart(5)}/${String(row.total).padEnd(5)} ${bar}`,
    )
  }
}

console.log(`\n  overall line coverage: ${sumHit}/${sumTotal} = ${overall.toFixed(1)}%  (${rows.length} files, ${rawFiles.length} raw dumps)`)
console.log(`  first-party line coverage (excludes vendor/): ${ownHit}/${ownTotal} = ${own.toFixed(1)}%`)

// `--gate` is the CI contract for the decoupled modules. A "free module" is one
// the tests can construct and drive entirely in-process: pure helpers and the
// dependency-injected factories. Five files are deliberately excluded — their
// job is to bind an external runtime (native SDK loader, DPAPI vault, remote
// HTTP verification, optional dsh-tools loader, SDK status enum) and their
// failure branches only exist with the real dependency. They keep a lower
// regression floor and are exercised by the contract/black-box layers.
if (args.has('--gate')) {
  const INTEGRATION = new Set([
    'lib/sdk.js',
    'lib/vault.js',
    'lib/evidence.js',
    'lib/tooling.js',
    'lib/broker-status.js',
  ])
  const libRows = rows.filter((row) => row.file.startsWith('lib/') && row.total > 0)
  const cold = libRows.filter((row) => row.hit === 0)
  const freeRows = libRows.filter((row) => !INTEGRATION.has(row.file))
  const integrationRows = libRows.filter((row) => INTEGRATION.has(row.file))
  const pctOf = (row) => (row.total ? (100 * row.hit) / row.total : 100)
  const thin = freeRows
    .filter((row) => row.hit > 0 && pctOf(row) < 90)
    .map((row) => `${row.file} ${pctOf(row).toFixed(1)}%`)
  const weakIntegration = integrationRows
    .filter((row) => pctOf(row) < 80)
    .map((row) => `${row.file} ${pctOf(row).toFixed(1)}%`)
  const problems = []
  if (own < 85) problems.push(`first-party ${own.toFixed(1)}% < 85% (regression floor)`)
  if (thin.length) problems.push(`${thin.length} free module(s) under 90%: ${thin.join(', ')}`)
  if (weakIntegration.length) problems.push(`${weakIntegration.length} integration adapter(s) under 80%: ${weakIntegration.join(', ')}`)
  if (cold.length) problems.push(`${cold.length} lib file(s) at 0%: ${cold.map((row) => row.file).join(', ')}`)
  if (problems.length) {
    console.error(`\n  coverage gate FAILED: ${problems.join('；')}`)
    process.exitCode = 1
  } else {
    console.log(
      `  coverage gate ok (every free module ≥ 90%; integration adapters ≥ 80%; first-party ${own.toFixed(1)}%)`,
    )
  }
}

if (wantReport) {
  const out = join(root, 'coverage')
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'coverage.json'), JSON.stringify({ overall, rows }, null, 2))
  const lines = [
    '# Coverage',
    '',
    `Overall line coverage: **${overall.toFixed(2)}%** (${sumHit}/${sumTotal} lines, ${rows.length} files)`,
    '',
    '| File | Covered | Total | % |',
    '| --- | ---: | ---: | ---: |',
    ...rows.map((row) => `| \`${row.file}\` | ${row.hit} | ${row.total} | ${row.pct.toFixed(1)}% |`),
    '',
  ]
  writeFileSync(join(out, 'coverage.md'), `${lines.join('\n')}\n`)
  if (!silent) console.log('  wrote coverage/coverage.md and coverage/coverage.json')
}
