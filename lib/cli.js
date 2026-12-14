// Bridge to the official `longbridge` CLI (the AI-native one, v0.3x).
//
// Why this exists: the desktop app has no local API, the NAPI SDK needs an
// App Key/Secret/Access Token pair, but the CLI is already authenticated with
// OAuth on this machine and speaks `--format json` for agents. So: CLI first,
// SDK second, public feed last.
//
// The CLI prints log-file warnings on stderr when %LOCALAPPDATA% is read-only;
// that is harmless. We only parse stdout and never treat stderr as fatal.
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import path from 'node:path'

export const CLI_SOURCE = 'cli'
const DEFAULT_TIMEOUT_MS = 25000

/** Where the CLI usually lives on Windows. Env override always wins. */
export function cliCandidates(env = process.env) {
  const home = env.USERPROFILE || env.HOME || ''
  const list = []
  if (env.LONGBRIDGE_CLI) list.push(env.LONGBRIDGE_CLI)
  list.push(
    path.join(home, 'scoop', 'shims', 'longbridge.exe'),
    path.join(home, 'scoop', 'apps', 'longbridge', 'current', 'longbridge.exe'),
    'C:\\Program Files\\Longbridge\\longbridge.exe',
    path.join(home, '.local', 'bin', 'longbridge'),
    '/usr/local/bin/longbridge',
  )
  return list.filter(Boolean)
}

let cached = { checked: false, path: null }

/** @returns {string|null} absolute path to the CLI, or null when it is not installed */
export function findCli({ env = process.env, exists = existsSync, refresh = false } = {}) {
  if (cached.checked && !refresh) return cached.path
  const found = cliCandidates(env).find((p) => {
    try {
      return exists(p)
    } catch {
      return false
    }
  })
  cached = { checked: true, path: found || null }
  return cached.path
}

export function resetCliCache() {
  cached = { checked: false, path: null }
}

// Dedicated asynchronous, single-symbol read. No quote marking, fallback,
// retries or generic argument channel. Reject mixed stdout documents.
const executeFile = promisify(execFile)
export async function cliResearchTrades(symbol, { binary, timeoutMs, signal, execute = executeFile } = {}) {
  if (typeof symbol !== 'string' || !/^\d{1,5}\.HK$/u.test(symbol)) throw cliError('BAD_SYMBOL', '无效港股代码。')
  const bin = binary || findCli()
  if (!bin) throw cliError('CLI_MISSING', '未找到长桥 CLI。')
  const timeout = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 8000) : 8000
  const { stdout } = await execute(bin, ['trades', symbol, '--count', '2', '--format', 'json'], {
    encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 16384, signal,
  })
  return JSON.parse(stdout)
}

function cliError(code, message, extra = {}) {
  const error = new Error(message)
  error.code = code
  Object.assign(error, extra)
  return error
}

/**
 * Test seam for the process runner. The black-box CLI harness installs a fake
 * that answers with fixture JSON, so every branch above (parsing, timeouts,
 * non-zero exits) is reachable without a real `longbridge` binary.
 */
let cliExec = null

export function setCliExec(fn = null) {
  cliExec = typeof fn === 'function' ? fn : null
}

/**
 * Run one CLI command and parse its JSON output.
 * @param {string[]} args e.g. ['quote', '700.HK']
 */
export function runCli(args, { timeoutMs = DEFAULT_TIMEOUT_MS, binary, env = process.env, exec = null } = {}) {
  const bin = binary || findCli({ env })
  if (!bin) {
    throw cliError(
      'CLI_MISSING',
      '没有找到 longbridge 命令行（CLI）。装好后可用 lb_status 确认；也可用 LONGBRIDGE_CLI 环境变量指定路径。',
    )
  }
  const run = exec || cliExec || execFileSync
  const argv = [...args, '--format', 'json']
  let stdout = ''
  try {
    stdout = run(bin, argv, {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 24 * 1024 * 1024,
      env,
    })
  } catch (error) {
    const killed = error?.killed || error?.signal === 'SIGTERM' || error?.code === 'ETIMEDOUT'
    if (killed) throw cliError('CLI_TIMEOUT', `longbridge ${args[0]} 超时（${timeoutMs}ms）。`, { cause: error })
    const stderr = String(error?.stderr || '').trim()
    const detail = stderr.split(/\r?\n/).filter((l) => l && !/^(Warning: Failed to create)/.test(l)).slice(-3).join(' ')
    throw cliError('CLI_FAILED', `longbridge ${args.join(' ')} 失败${detail ? `：${detail}` : `（退出码 ${error?.status ?? '?'}）`}。`, {
      cause: error,
      status: error?.status ?? null,
    })
  }
  const text = String(stdout || '').trim()
  if (!text) throw cliError('CLI_BAD_JSON', `longbridge ${args.join(' ')} 没有输出。`)
  return parseCliJson(text, args.join(' '))
}

/**
 * The CLI may print several JSON documents on stdout: a payload array, then an
 * `{"error":...}` object for symbols it could not resolve (exit code stays 0).
 * Parsing the whole text failed on that, so scan every top-level value: any
 * object carrying `error` or `code >= 400` is a CLI failure, otherwise the last
 * complete value wins. The raw text (truncated) rides along so a token expiry is
 * reported instead of silently downgrading to the delayed public feed.
 */
function cliFailure(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  if (value.error) return String(value.error)
  const code = Number(value.code)
  if (Number.isFinite(code) && code >= 400) return value.message ? `code=${code} ${value.message}` : `code=${code}`
  return null
}

export function parseCliJson(text, label = '') {
  const raw = String(text || '').trim()
  const values = []
  let start = -1
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch.charCodeAt(0) === 92) escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (start < 0) {
      if (ch === '[' || ch === '{') {
        start = i
        depth = 1
      }
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '[' || ch === '{') depth += 1
    else if (ch === ']' || ch === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          values.push(JSON.parse(raw.slice(start, i + 1)))
        } catch {
          // A log line that merely looks like a value: ignore it and rescan.
        }
        start = -1
      }
    }
  }
  if (!values.length) {
    try {
      return JSON.parse(raw)
    } catch {
      throw cliError('CLI_BAD_JSON', `longbridge ${label ? `${label} ` : ''}的输出不是 JSON：${raw.slice(0, 200)}`)
    }
  }
  for (const value of values) {
    const failure = cliFailure(value)
    if (failure) {
      throw cliError('CLI_ERROR', `longbridge ${label ? `${label} ` : ''}返回错误（${failure}）：${raw.slice(0, 200)}`, {
        detail: failure,
      })
    }
  }
  return values[values.length - 1]
}

function num(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function currencyOf(symbol) {
  const upper = String(symbol || '').toUpperCase()
  if (upper.endsWith('.HK')) return 'HKD'
  if (upper.endsWith('.US')) return 'USD'
  // A-shares are budgeted in offshore CNH everywhere else in this plugin, so a
  // quote must not come back stamped CNY or currency checks start disagreeing.
  if (upper.endsWith('.SH') || upper.endsWith('.SZ')) return 'CNH'
  if (upper.endsWith('.SG')) return 'SGD'
  return 'USD'
}

function positiveInt(value) {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function marketOfSymbol(symbol) {
  const suffix = String(symbol || '').toUpperCase().split('.').pop()
  if (suffix === 'HK' || suffix === 'US' || suffix === 'SH' || suffix === 'SZ') return suffix
  return null
}

function quoteStatus(status) {
  const text = status === null || status === undefined || status === '' ? null : String(status)
  return { status: text, halted: text === null ? null : text.toLowerCase() !== 'normal' }
}

/** CLI quote rows → the same shape the SDK returns, so callers stay agnostic. */
export function normalizeQuoteRows(rows, { now = Date.now() } = {}) {
  // A plain `longbridge quote` carries no exchange timestamp; it is a snapshot
  // taken now, so report the fetch time and label it as such (never as tick time).
  const fetchedAt = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const quotedAt = new Date(fetchedAt).toISOString()
  return (Array.isArray(rows) ? rows : []).map((row) => {
    const symbol = String(row.symbol || '').toUpperCase()
    const state = quoteStatus(row.status)
    return {
      symbol,
      lastDone: num(row.last),
      prevClose: num(row.prev_close),
      open: num(row.open),
      high: num(row.high),
      low: num(row.low),
      volume: num(row.volume),
      turnover: num(row.turnover),
      change: num(row.change_value),
      changePct: num(row.change_percentage),
      status: state.status,
      halted: state.halted,
      market: marketOfSymbol(symbol),
      lotSize: positiveInt(row.lot_size),
      currency: currencyOf(row.symbol),
      quotedAt,
      quotedAtSource: 'fetch',
      timestamp: fetchedAt,
      source: CLI_SOURCE,
    }
  }).filter((q) => q.symbol)
}

/** CLI kline rows → SDK candlestick-ish objects. */
export function normalizeCandleRows(rows) {
  // CLI output occasionally carries null rows; one of them used to abort the
  // whole candle parse with a TypeError.
  return (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === 'object').map((row) => ({
    timestamp: row.time ? Date.parse(row.time) : null,
    open: num(row.open),
    high: num(row.high),
    low: num(row.low),
    close: num(row.close),
    volume: num(row.volume),
    turnover: num(row.turnover),
  })).filter((c) => Number.isFinite(c.close))
}

const PERIODS = {
  day: 'day', week: 'week', month: 'month', year: 'year',
  min1: '1m', min5: '5m', min15: '15m', min30: '30m', min60: '1h',
}

export function cliPeriod(period) {
  const key = String(period || 'day').toLowerCase()
  return PERIODS[key] || 'day'
}

const SYMBOL_SHAPE = /^[A-Z0-9.]+[.][A-Z]{2}$/

function quoteMissingReason(error) {
  const code = String(error?.code || '')
  if (code === 'CLI_ERROR') return 'CLI_ERROR'
  if (code === 'CLI_MISSING') return 'CLI_MISSING'
  if (code === 'CLI_TIMEOUT') return 'CLI_TIMEOUT'
  if (code === 'CLI_BAD_JSON') return 'BAD_RESPONSE'
  return 'NO_DATA'
}

/**
 * Like `cliQuotes`, but keeps why a symbol has no quote. `missing` entries are
 * `{ symbol, reason, message? }` with reason BAD_SYMBOL | NO_DATA | CLI_ERROR |
 * CLI_MISSING | CLI_TIMEOUT | BAD_RESPONSE, so `lb_quote` can say "代码错" vs
 * "无数据" instead of printing one generic "无数据".
 */
export function cliQuoteScan(symbols, options = {}) {
  const list = []
  const seen = new Set()
  const missing = []
  for (const symbol of symbols || []) {
    const key = String(symbol ?? '').trim().toUpperCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    if (!SYMBOL_SHAPE.test(key)) {
      missing.push({ symbol: key, reason: 'BAD_SYMBOL' })
      continue
    }
    list.push(key)
  }
  const quotes = []
  if (!list.length) return { quotes, missing }
  const batch = list.slice(0, 50)
  try {
    quotes.push(...normalizeQuoteRows(runCli(['quote', ...batch], options)))
  } catch (error) {
    // One unknown code must not cost the caller the whole batch. Retry singly,
    // and keep each failure's reason instead of swallowing it.
    if (batch.length === 1) {
      missing.push({ symbol: batch[0], reason: quoteMissingReason(error), message: String(error?.message ?? error) })
      return { quotes, missing }
    }
    for (const symbol of batch) {
      try {
        const rows = normalizeQuoteRows(runCli(['quote', symbol], options))
        if (rows.length) quotes.push(...rows)
        else missing.push({ symbol, reason: 'NO_DATA' })
      } catch (singleError) {
        missing.push({
          symbol,
          reason: quoteMissingReason(singleError),
          message: String(singleError?.message ?? singleError),
        })
      }
    }
  }
  const got = new Set(quotes.map((quote) => quote.symbol))
  for (const symbol of batch) {
    if (missing.some((item) => item.symbol === symbol)) continue
    // The CLI may normalize a code (0005.HK -> 5.HK); accept that spelling.
    if (got.has(symbol) || got.has(symbol.replace(/^0+(?=[0-9])/, ''))) continue
    missing.push({ symbol, reason: 'NO_DATA' })
  }
  for (const symbol of list.slice(50)) missing.push({ symbol, reason: 'NOT_REQUESTED' })
  return { quotes, missing }
}

export function cliQuotes(symbols, options = {}) {
  const scan = cliQuoteScan(symbols, options)
  if (scan.quotes.length) return scan.quotes
  const hard = scan.missing.find((item) => item.reason !== 'NO_DATA' && item.reason !== 'BAD_SYMBOL')
  if (hard) throw cliError(hard.reason, hard.message || `longbridge quote 没有返回 ${hard.symbol} 的行情。`)
  return []
}

export function cliKlines(symbol, { period = 'day', count = 100, adjust = 'none' } = {}, options = {}) {
  const rows = runCli(
    ['kline', String(symbol).toUpperCase(), '--period', cliPeriod(period), '--count', String(Math.min(1000, Math.max(1, count))), '--adjust', adjust === 'forward' ? 'forward' : 'none'],
    options,
  )
  return normalizeCandleRows(rows)
}

export function cliKlineHistory(symbol, { start, end, period = 'day', adjust = 'none' } = {}, options = {}) {
  const rows = runCli(
    ['kline', 'history', String(symbol).toUpperCase(), '--start', start, '--end', end, '--period', cliPeriod(period), '--adjust', adjust === 'forward' ? 'forward' : 'none'],
    options,
  )
  return normalizeCandleRows(rows)
}

/** Static reference data: lot size is what makes a "100 shares" order legal or not. */
export function cliStatic(symbols, options = {}) {
  const rows = runCli(['static', ...(symbols || []).map((s) => String(s).toUpperCase())], options)
  const out = {}
  for (const row of Array.isArray(rows) ? rows : []) {
    out[String(row.symbol || '').toUpperCase()] = {
      name: row.name ?? null,
      currency: row.currency ?? currencyOf(row.symbol),
      lotSize: positiveInt(row.lot_size),
      eps: num(row.eps),
      bps: num(row.bps),
      dividend: num(row.dividend),
    }
  }
  return out
}

export function cliCheck(options = {}) {
  const data = runCli(['check'], options)
  const token = data?.session?.token || null
  return { token, region: data?.dc_region ?? null, raw: data }
}

export function cliPositions(options = {}) {
  const rows = runCli(['positions'], options)
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    symbol: String(row.symbol || '').toUpperCase(),
    name: row.name ?? null,
    quantity: num(row.quantity) ?? 0,
    available: num(row.available) ?? 0,
    costPrice: num(row.cost_price),
    currency: row.currency ?? currencyOf(row.symbol),
  }))
}

export function cliAssets(options = {}) {
  const rows = runCli(['assets'], options)
  const out = {}
  for (const row of Array.isArray(rows) ? rows : []) {
    out[String(row.currency || '').toUpperCase()] = {
      netAssets: num(row.net_assets),
      cash: num(row.total_cash),
      buyPower: num(row.buy_power),
      riskLevel: row.risk_level ?? null,
    }
  }
  return out
}

/**
 * Orders are two-phase in the CLI: without `--execute` it is a dry run that
 * prints a single-use `confirmation_code`; re-running the *identical* command
 * with `--execute <CODE>` sends it. The code is bound to that exact request, so
 * the preview is what gets executed — never build the args twice from scratch.
 */
export function orderArgs({ side, symbol, quantity, price, orderType, remark }, executeCode) {
  const args = ['order', String(side).toLowerCase(), String(symbol).toUpperCase(), String(quantity)]
  if (Number.isFinite(Number(price))) args.push('--price', Number(price).toFixed(3))
  if (orderType) args.push('--order-type', String(orderType).toUpperCase())
  if (remark) args.push('--remark', String(remark).slice(0, 255))
  if (executeCode) args.push('--execute', String(executeCode))
  return args
}

/** Dry run. Nothing is sent; throws CLI_FAILED when the broker would reject it. */
export function cliOrderPreview(request, options = {}) {
  const data = runCli(orderArgs(request), options)
  return {
    dryRun: data?.dry_run !== false,
    code: data?.confirmation_code ? String(data.confirmation_code) : null,
    lastPrice: num(data?.last_price),
    estimatedAmount: num(data?.estimated_amount),
    symbol: data?.symbol ? String(data.symbol).toUpperCase() : null,
    quantity: num(data?.quantity),
    price: num(data?.price),
    orderType: data?.order_type ?? null,
    raw: data,
  }
}

/** The real thing: same args plus the preview code. */
export function cliOrderExecute(request, code, options = {}) {
  const data = runCli(orderArgs(request, code), options)
  if (data?.dry_run === true || data?.submitted === false) {
    throw cliError('CLI_NOT_SUBMITTED', 'CLI 仍然返回模拟结果（dry_run），订单没有真正提交。')
  }
  return {
    orderId: data?.order_id ? String(data.order_id) : null,
    raw: data,
  }
}

export function cliOrderCancel(orderId, { executeCode } = {}, options = {}) {
  const args = ['order', 'cancel', String(orderId)]
  if (executeCode) args.push('--execute', String(executeCode))
  return runCli(args, options)
}

export function cliOrderList({ history = false, symbol, start } = {}, options = {}) {
  const args = ['order']
  if (history) args.push('--history')
  if (start) args.push('--start', start)
  if (symbol) args.push('--symbol', String(symbol).toUpperCase())
  const rows = runCli(args, options)
  return Array.isArray(rows) ? rows : []
}
