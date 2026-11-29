// Small formatting helpers: the SDK returns Decimal wrappers for prices and amounts.
import { mkdirSync, appendFileSync, readFileSync, statSync, openSync, readSync, closeSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { expandHome } from './sdk.js'
import { redactValue } from './redact.js'

// Audit health is process-wide state, exported as live bindings: `lb_status` can
// report "the audit file is not writable" instead of failing silently.
export let auditFailures = 0
export let lastAuditError = null
const auditWarned = new Set()

/** Accepts Decimal wrapper, string, number, bigint → finite number (NaN when unusable). */
export function num(value) {
  if (value === null || value === undefined) return Number.NaN
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string') return Number.parseFloat(value)
  if (typeof value === 'object') {
    // `value` is consulted before `toString`: every plain object inherits
    // Object.prototype.toString, so that first turned `{ value: 12 }` into NaN.
    for (const key of ['toNumber', 'value', 'toFixed', 'toString']) {
      const candidate = value[key]
      if (candidate === null || candidate === undefined) continue
      if (typeof candidate === 'function') {
        try {
          const parsed = Number.parseFloat(key === 'toFixed' ? candidate.call(value, 6) : candidate.call(value))
          if (Number.isFinite(parsed)) return parsed
        } catch {
          // try the next accessor
        }
        continue
      }
      if (typeof candidate === 'number' || typeof candidate === 'string') {
        const parsed = Number.parseFloat(candidate)
        if (Number.isFinite(parsed)) return parsed
      }
    }
  }
  return Number.NaN
}

export function money(value, currency = '') {
  const n = num(value)
  if (!Number.isFinite(n)) return '—'
  const text = n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return currency ? `${text} ${currency}` : text
}

export function price(value) {
  const n = num(value)
  if (!Number.isFinite(n)) return '—'
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
}

export function signed(value, currency = '') {
  const n = num(value)
  if (!Number.isFinite(n)) return '—'
  const sign = n > 0 ? '+' : ''
  return `${sign}${money(n, currency)}`
}

export function pct(value) {
  const n = num(value)
  if (!Number.isFinite(n)) return '—'
  return `${n > 0 ? '+' : ''}${(n * 100).toFixed(2)}%`
}

export function qty(value) {
  const n = num(value)
  if (!Number.isFinite(n)) return String(value ?? '—')
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

export function ts(value) {
  let d = null
  if (value instanceof Date) d = value
  else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) d = new Date(value)
  else {
    const n = num(value)
    if (Number.isFinite(n)) {
      const ms = n > 1e12 ? n : n > 1e9 ? n * 1000 : n
      d = new Date(ms)
    }
  }
  if (!d) return '—'
  if (Number.isNaN(d.getTime())) return '—'
  const pad = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** Compact aligned table: first row is the header. */
export function table(rows) {
  if (!rows.length) return '（空）'
  const width = []
  for (const row of rows) row.forEach((cell, i) => (width[i] = Math.max(width[i] ?? 0, String(cell).length)))
  return rows
    .map((row) => row.map((cell, i) => (i === row.length - 1 ? String(cell) : String(cell).padEnd(width[i]))).join('  ').trimEnd())
    .join('\n')
}

function noteAuditFailure(target, error) {
  auditFailures += 1
  lastAuditError = { at: new Date().toISOString(), path: target, message: error?.message || String(error) }
  // Warn once per path: a broken audit directory would otherwise spam every call.
  if (!auditWarned.has(target)) {
    auditWarned.add(target)
    console.warn(`[audit] 审计日志写入失败（${target}）：${error?.message || error}`)
  }
  return lastAuditError
}

/** Shared writer: returns the path on success, or the recorded failure. */
// Keep the append-only log bounded: a long-running install would otherwise make
// every panel timeline call read a file that grows without limit.
const AUDIT_ROTATE_BYTES = 16 * 1024 * 1024

function rotateAudit(target) {
  try {
    if (statSync(target).size < AUDIT_ROTATE_BYTES) return
    // Keep a small ring, not a single archive. Deleting `.1` on every roll meant
    // the second rotation destroyed the only copy of the first — useless when the
    // question is "what happened last week".
    const KEEP = 5
    try {
      rmSync(`${target}.${KEEP}`, { force: true })
    } catch {
      // best effort
    }
    for (let index = KEEP - 1; index >= 1; index -= 1) {
      try {
        renameSync(`${target}.${index}`, `${target}.${index + 1}`)
      } catch {
        // no such archive yet
      }
    }
    renameSync(target, `${target}.1`)
  } catch {
    // Missing file or a locked log: appending still works, rotation is optional.
  }
}

function writeAudit(file, entry) {
  const target = expandHome(file) || defaultAuditFile()
  try {
    mkdirSync(path.dirname(target), { recursive: true })
    rotateAudit(target)
    appendFileSync(target, `${JSON.stringify(redactValue({ ts: new Date().toISOString(), ...entry }))}\n`, 'utf8')
    return { ok: true, target }
  } catch (error) {
    return { ok: false, target, error }
  }
}

/** Append one JSON line to the audit log; never throws into a tool call. */
export function audit(file, entry) {
  const result = writeAudit(file, entry)
  if (result.ok) return result.target
  noteAuditFailure(result.target, result.error)
  return null
}

/**
 * Same append, but throws `[AUDIT_FAILED]` when the log cannot be written: use it
 * where losing the audit trail must abort the operation (e.g. an approval record).
 * Also accepts `auditStrict(entry)` to write to the default audit file.
 */
export function auditStrict(file, entry) {
  // Two call shapes: auditStrict(entry) and auditStrict(file, entry). A null/blank
  // file means "default log", and must still write the supplied entry rather than
  // serialising null.
  const hasFile = typeof file === 'string' && file.trim() !== ''
  const target = hasFile ? file : null
  const payload = hasFile ? entry : (entry ?? file)
  const result = writeAudit(target, payload)
  if (result.ok) return result.target
  const failure = noteAuditFailure(result.target, result.error)
  throw Object.assign(
    new Error(`[AUDIT_FAILED] 审计日志写入失败（${result.target}）：${failure.message}`),
    { code: 'AUDIT_FAILED', path: result.target },
  )
}

/** Snapshot for `lb_status`: is the audit trail healthy, and what broke last. */
export function auditHealth() {
  return { ok: auditFailures === 0, failures: auditFailures, lastError: lastAuditError }
}

/**
 * Read back the audit log (newest last in the file). Used by the panel to show a
 * pipeline or team's history: the file is append-only JSONL, so a line that does
 * not parse (crash during a write) is skipped instead of breaking the view.
 */
export function readAudit(file, { limit = 200 } = {}) {
  const target = expandHome(file) || defaultAuditFile()
  const cap = Math.max(1, Math.min(Number(limit) || 200, 5000))
  let text = ''
  try {
    const size = statSync(target).size
    // Read only the tail that can hold `limit` rows; a 500 MB log should not be
    // parsed in full just to show the last 200 events.
    const window = Math.max(256 * 1024, cap * 512)
    if (size <= window) {
      text = readFileSync(target, 'utf8')
    } else {
      const fd = openSync(target, 'r')
      try {
        const buffer = Buffer.alloc(window)
        readSync(fd, buffer, 0, window, size - window)
        text = buffer.toString('utf8')
        const firstNewline = text.indexOf('\n')
        // The first line is almost certainly cut mid-row.
        if (firstNewline >= 0) text = text.slice(firstNewline + 1)
      } finally {
        closeSync(fd)
      }
    }
  } catch {
    return []
  }
  const lines = text.split('\n')
  const out = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const row = JSON.parse(trimmed)
      if (row && typeof row === 'object') out.push(row)
    } catch {
      continue
    }
  }
  return out.slice(-Math.max(1, Math.min(Number(limit) || 200, 5000)))
}

export function defaultAuditFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'audit.jsonl')
}

export function defaultPaperFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'paper.json')
}

export function defaultPoolsFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'pools.json')
}

export function defaultEvidenceFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'evidence.json')
}

export function defaultForecastsFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'forecasts.json')
}

/** Tickets, the signing key and today's counters: the state that must survive a restart. */
export function defaultStateFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'state.json')
}

export function defaultPipelinesFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'pipelines.json')
}

/** Calibration samples + the evidence model they fitted: another restart-safe file. */
export function defaultLearningFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'learning.json')
}

/** One agent team per pipeline: tokens are restart-safe like everything else. */
export function defaultCrewsFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'crews.json')
}

export function defaultBacktestFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'backtest.json')
}

/**
/**
 * Field selection for read tools (roadmap T2.1). `paths` are dot-separated and
 * may cross an array (`items.name`): every element is projected and the array
 * keeps its length, so a caller can still tell rows apart. A path that does not
 * exist at all is an error rather than a silent empty object — a typo in a
 * field name should be visible, not look like "this stock has no data".
 */
export function pickFields(value, paths) {
  if (paths === undefined || paths === null) return value
  if (!Array.isArray(paths)) {
    throw new Error('[UNKNOWN_FIELD] paths 必须是字符串数组，例如 ["lastDone","volume"]。')
  }
  if (paths.length === 0) return value
  const known = collectPaths(value, '', new Set(), 0)
  const picked = {}
  for (const raw of paths) {
    const field = String(raw ?? '').trim()
    if (!field) continue
    const result = projectPath(value, field.split('.'))
    if (!result.found) {
      const { best, distance } = nearestPath(field, known)
      const hint = best && distance <= Math.max(2, Math.floor(field.length / 4)) ? `；最接近的是「${best}」` : ''
      const sample = [...known].slice(0, 8).join('、')
      throw new Error(
        `[UNKNOWN_FIELD] 没有字段「${field}」${hint}。可用字段：${sample}${known.size > 8 ? '…' : ''}`,
      )
    }
    mergeSelected(picked, result.value)
  }
  return picked
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Dot paths of the values in a sample payload; arrays contribute the first item. */
function collectPaths(value, prefix, out, depth) {
  if (depth > 8 || !value || typeof value !== 'object') return out
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, prefix, out, depth + 1)
    return out
  }
  for (const [key, child] of Object.entries(value)) {
    const next = prefix ? `${prefix}.${key}` : key
    if (isPlainObject(child)) collectPaths(child, next, out, depth + 1)
    else out.add(next)
  }
  return out
}

/** Project one path: `{found, value}` where value keeps the enclosing shape. */
function projectPath(node, parts) {
  if (parts.length === 0) return { found: true, value: node }
  if (Array.isArray(node)) {
    let found = false
    const items = node.map((item) => {
      const result = projectPath(item, parts)
      if (result.found) found = true
      return result.found ? result.value : {}
    })
    return { found, value: items }
  }
  if (!isPlainObject(node)) return { found: false }
  const [head, ...rest] = parts
  if (!Object.prototype.hasOwnProperty.call(node, head)) return { found: false }
  const result = projectPath(node[head], rest)
  if (!result.found) return { found: false }
  return { found: true, value: { [head]: result.value } }
}

function mergeSelected(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (Array.isArray(value) && Array.isArray(target[key])) {
      target[key] = value.map((item, index) => {
        const existing = target[key][index]
        if (isPlainObject(existing) && isPlainObject(item)) {
          mergeSelected(existing, item)
          return existing
        }
        return item
      })
    } else if (isPlainObject(value) && isPlainObject(target[key])) {
      mergeSelected(target[key], value)
    } else {
      target[key] = value
    }
  }
  return target
}

function nearestPath(field, known) {
  let best = null
  let distance = Number.POSITIVE_INFINITY
  for (const candidate of known) {
    const next = editDistance(field, candidate)
    if (next < distance) {
      best = candidate
      distance = next
    }
  }
  return { best, distance }
}

function editDistance(a, b) {
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0]
    previous[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const saved = previous[j]
      previous[j] = Math.min(
        previous[j] + 1,
        previous[j - 1] + 1,
        diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
      diagonal = saved
    }
  }
  return previous[b.length]
}

/**
 * T2.5: one byte budget for every tool response. The model pays for these
 * bytes on every call, and a long positions list used to be able to crowd out
 * the actual question. Tools that return lists share `truncateList` so the
 * caller can tell "there are only 5" from "you are seeing the first 5".
 */
export const MAX_TOOL_BYTES = 24_000

export function truncateList(rows, limit, { defaultLimit = 20, maxLimit = 100 } = {}) {
  const list = Array.isArray(rows) ? rows : []
  const asked = Number(limit)
  const cap = Number.isFinite(asked) && asked > 0 ? Math.min(Math.floor(asked), maxLimit) : defaultLimit
  return {
    rows: list.slice(0, cap),
    returned: Math.min(list.length, cap),
    total: list.length,
    truncated: list.length > cap,
    limit: cap,
  }
}

export function truncationNote(result, label = '条') {
  if (!result?.truncated) return ''
  return `\n（已截断：返回 ${result.returned}/${result.total} ${label}，用 limit 收窄或翻页。）`
}

/**
 * Last line of defence for a tool reply: a giant table or an odd error payload
 * can still blow the model's context even after list limits. Cut on a UTF-8
 * boundary and say why, so the caller knows to narrow the query instead of
 * assuming the text simply ended.
 */
export function clampToolText(text, maxBytes = MAX_TOOL_BYTES) {
  if (typeof text !== 'string') return text
  const encoder = new TextEncoder()
  if (encoder.encode(text).length <= maxBytes) return text
  const fullSuffix = `\n…（输出超过 ${maxBytes} 字节，已截断；用 fields / limit 收窄。）`
  const suffix = encoder.encode(fullSuffix).length > maxBytes / 2 ? '\n…（已截断）' : fullSuffix
  const budget = maxBytes - encoder.encode(suffix).length
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (encoder.encode(text.slice(0, mid)).length <= budget) low = mid
    else high = mid - 1
  }
  return `${text.slice(0, low)}${suffix}`
}
