// Print the uncovered line ranges of one instrumented file.
//
//   node scripts/coverage-uncovered.mjs index.js
//   node scripts/coverage-uncovered.mjs index.js --max 120
//
// Shares the raw-dump reading rules with scripts/coverage.mjs (nested ranges,
// innermost owner, merged duplicates) but exits after one file so it can be used
// for targeted test planning.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const target = process.argv[2] || 'index.js'
const maxRanges = Number(process.argv.includes('--max') ? process.argv[process.argv.indexOf('--max') + 1] : 80)
const rawDir = join(root, 'coverage', '.raw')

let rawFiles
try {
  rawFiles = readdirSync(rawDir).filter((name) => name.endsWith('.json'))
} catch {
  console.error(`no raw coverage in ${relative(root, rawDir)} — run: bash scripts/coverage.sh`)
  process.exit(1)
}

const absTarget = resolve(root, target)
const text = readFileSync(absTarget, 'utf8')
const starts = [0]
for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) starts.push(i + 1)

function lineAt(offset) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low + 1
}

const dumps = [] // one range list per dump, so block shapes are never mixed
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
    if (path !== absTarget) continue
    const list = []
    for (const fn of script.functions || []) {
      for (const range of fn.ranges || []) {
        if (range.endOffset > range.startOffset) list.push({ start: range.startOffset, end: range.endOffset, count: range.count })
      }
    }
    if (list.length) dumps.push(list)
  }
}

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
  let best = null
  for (let i = low - 1; i >= 0; i -= 1) {
    const range = list[i]
    if (range.end <= offset) continue
    if (!best) {
      best = range
      continue
    }
    if (range.start !== best.start) break
    if (range.count > best.count) best = range
  }
  return best
}

const uncovered = []
const covered = new Set()
const seen = new Set()
for (const rawList of dumps) {
  const list = sortRanges(rawList)
  for (let line = 1; line < starts.length; line += 1) {
    const begin = starts[line - 1]
    const chunk = text.slice(begin, line + 1 < starts.length ? starts[line] : text.length)
    if (!chunk.trim()) continue
    const offset = begin + (chunk.length - chunk.trimStart().length)
    const owner = innermost(list, offset)
    if (!owner) continue
    seen.add(line)
    if (owner.count > 0) covered.add(line)
  }
}
for (const line of seen) if (!covered.has(line)) uncovered.push(line)
uncovered.sort((a, b) => a - b)

const ranges = []
for (const line of uncovered) {
  const last = ranges[ranges.length - 1]
  if (last && line === last.to + 1) last.to = line
  else ranges.push({ from: line, to: line })
}
console.log(`${relative(root, absTarget)}: ${covered.size} covered, ${uncovered.length} uncovered, ${ranges.length} ranges`)
for (const range of ranges.slice(0, maxRanges)) console.log(`${range.from}-${range.to}`)
