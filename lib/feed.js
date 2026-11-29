// Public quote feed (Tencent market data, no credentials required).
//
// Why this exists: the agent team must be able to look at prices even when the
// Longbridge OpenAPI credentials are missing. Longbridge quotes stay the source
// of truth whenever they are available; this module is the fallback for reads
// only. It never touches orders, tickets, or the audit trail.

import { parseExchangeTime } from './market.js'

const FEED_ENDPOINT = 'https://qt.gtimg.cn/q='
export const FEED_TIMEOUT_MS = 8000
export const FEED_SOURCE = 'public'

const MARKETS = new Set(['HK', 'SH', 'SZ', 'US'])
const CURRENCIES = { HK: 'HKD', SH: 'CNH', SZ: 'CNH', US: 'USD' }

/** Split `700.HK` into code and market, or null when the shape is wrong. */
export function splitSymbol(symbol) {
  const raw = String(symbol ?? '')
    .trim()
    .toUpperCase()
  const match = /^([A-Z0-9.]+)\.([A-Z]{2})$/.exec(raw)
  if (!match) return null
  const [, code, market] = match
  if (!MARKETS.has(market)) return null
  return { code, market }
}

/** Our symbol (`700.HK`) to the feed's code (`hk00700`). */
export function toFeedCode(symbol) {
  const parts = splitSymbol(symbol)
  if (!parts) return null
  const { code, market } = parts
  if (market === 'HK') {
    if (!/^\d{1,5}$/.test(code)) return null
    return `hk${code.padStart(5, '0')}`
  }
  if (market === 'SH' || market === 'SZ') {
    if (!/^\d{6}$/.test(code)) return null
    return `${market.toLowerCase()}${code}`
  }
  if (!/^[A-Z][A-Z.-]{0,9}$/.test(code)) return null
  return `us${code}`
}

/** The feed's code back to our symbol shape. */
export function fromFeedCode(feedCode) {
  const match = /^(hk|sh|sz|us)(.+)$/i.exec(String(feedCode ?? ''))
  if (!match) return null
  const market = match[1].toUpperCase()
  const code = match[2]
  if (market === 'HK') {
    if (!/^\d+$/.test(code)) return null
    return `${code.replace(/^0+(?=\d)/, '')}.HK`
  }
  if (market === 'SH' || market === 'SZ') return `${code}.${market}`
  if (!/^[A-Z0-9.-]+$/i.test(code)) return null
  return `${code.toUpperCase()}.US`
}

function normalizeTime(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return null
  if (/^\d{14}$/.test(text)) {
    return (
      `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}` +
      ` ${text.slice(8, 10)}:${text.slice(10, 12)}:${text.slice(12, 14)}`
    )
  }
  if (/^\d{4}[/-]\d{1,2}[/-]\d{1,2}/.test(text)) return text.replace(/\//g, '-')
  return text
}

function finite(value) {
  // An empty field is "unknown", not zero: Number('') is 0, which rendered a
  // missing prevClose as a -100% move. Only real numbers/strings get parsed.
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && value.trim() === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** Feed timestamp (exchange wall clock) into a real instant plus an ISO stamp. */
function feedTime(raw, market) {
  const text = normalizeTime(raw)
  if (!text) return { quotedAt: null, timestamp: null }
  const stamp = parseExchangeTime(text, market)
  if (Number.isFinite(stamp)) return { quotedAt: new Date(stamp).toISOString(), timestamp: stamp }
  return { quotedAt: text, timestamp: null }
}

/**
 * One `v_hk00700="..."` payload into a quote shaped like the Longbridge one,
 * so callers can keep using `quoteMap()` unchanged.
 */
export function parseFeedLine(feedCode, raw) {
  const symbol = fromFeedCode(feedCode)
  if (!symbol) return null
  const fields = String(raw ?? '').split('~')
  if (fields.length < 35) return null
  const lastDone = finite(fields[3])
  if (lastDone === null || lastDone <= 0) return null
  const market = splitSymbol(symbol)?.market
  const prevClose = finite(fields[4])
  const change = finite(fields[31])
  const rawVolume = finite(fields[6])
  // Tencent reports Shanghai/Shenzhen volume in lots (手); the rest of the
  // plugin (and the SDK) counts shares, so convert here, once.
  const volume = rawVolume === null || (market !== 'SH' && market !== 'SZ') ? rawVolume : rawVolume * 100
  const time = feedTime(fields[30], market)
  return {
    symbol,
    name: String(fields[1] ?? '').trim(),
    lastDone,
    prevClose,
    open: finite(fields[5]),
    high: finite(fields[33]),
    low: finite(fields[34]),
    volume,
    change,
    changePct: finite(fields[32]),
    currency: CURRENCIES[market] ?? null,
    market,
    lotSize: null,
    status: null,
    halted: null,
    quotedAt: time.quotedAt,
    quotedAtSource: time.timestamp === null ? null : 'exchange',
    timestamp: time.timestamp,
    source: FEED_SOURCE,
  }
}

function ageOf(stamp, now) {
  const age = Number(now) - stamp
  if (!Number.isFinite(age)) return null
  // A quote more than two minutes in the future means a clock or timezone bug,
  // not freshness. Small skew is real (exchange clock vs host clock): clamp it.
  if (age < -120000) return null
  return age < 0 ? 0 : age
}

/**
 * Age of a quote in milliseconds, or null when the source gave no clock.
 * A quote without a clock is not "fresh" — it is unknown, and the caller decides
 * whether unknown is acceptable (paper) or not (live).
 * The third argument (`{ market }`) tells the parser which exchange clock a bare
 * `quotedAt` wall time belongs to; otherwise `quote.market` / the symbol suffix
 * is used, and a zone-less time falls back to host-local (legacy behavior).
 */
export function quoteAgeMs(quote, now = Date.now(), { market = null } = {}) {
  if (!quote) return null
  const direct = Number(quote.timestamp)
  if (Number.isFinite(direct) && direct > 0) return ageOf(direct, now)
  const text = String(quote.quotedAt ?? '').trim()
  if (!text) return null
  const zone = market || quote.market || splitSymbol(quote.symbol)?.market || null
  const parsed = parseExchangeTime(text, zone)
  if (!Number.isFinite(parsed)) return null
  return ageOf(parsed, now)
}

/** Whole response body into quotes plus the codes that came back empty. */
export function parseFeedBody(text) {
  const quotes = []
  const missing = []
  for (const chunk of String(text ?? '').split(';')) {
    const match = /v_([a-zA-Z0-9_]+)="([^"]*)"/.exec(chunk.trim())
    if (!match) continue
    const quote = parseFeedLine(match[1], match[2])
    if (quote) quotes.push(quote)
    else missing.push(match[1])
  }
  return { quotes, missing }
}

function decodeBody(buffer) {
  try {
    return new TextDecoder('gbk').decode(buffer)
  } catch {
    // Electron builds without full ICU still give usable numbers, only the
    // Chinese names degrade to replacement characters.
    return new TextDecoder('utf-8').decode(buffer)
  }
}

/**
 * Fetch quotes for our symbols. Unknown/invalid symbols are reported instead of
 * silently dropped, so the caller can say which ones have no public data.
 */
export async function fetchPublicQuotes(symbols, { timeoutMs = FEED_TIMEOUT_MS, fetchImpl } = {}) {
  const wanted = []
  const unsupported = []
  const seen = new Set()
  for (const symbol of symbols || []) {
    const key = String(symbol ?? '')
      .trim()
      .toUpperCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const feedCode = toFeedCode(key)
    if (feedCode) wanted.push({ symbol: key, feedCode })
    else unsupported.push(key)
  }
  if (!wanted.length) {
    return {
      quotes: [],
      unsupported,
      missing: [],
      missingDetail: unsupported.map((symbol) => ({ symbol, reason: 'UNSUPPORTED' })),
    }
  }

  const doFetch = fetchImpl ?? globalThis.fetch
  if (typeof doFetch !== 'function') {
    const error = new Error('当前运行环境没有 fetch，无法使用公开行情。')
    error.code = 'FEED_UNAVAILABLE'
    throw error
  }

  const url = FEED_ENDPOINT + Array.from(new Set(wanted.map((w) => w.feedCode))).join(',')
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  const timer = controller ? setTimeout(() => controller.abort(), Math.max(1000, timeoutMs)) : null
  timer?.unref?.()
  try {
    const response = await doFetch(url, {
      signal: controller?.signal,
      headers: { accept: '*/*', 'user-agent': 'longbridge-trader/0.3 (deepseek-harness)' },
    })
    if (!response || !response.ok) {
      const error = new Error(`公开行情接口返回 ${response?.status ?? '无响应'}。`)
      error.code = 'FEED_UNAVAILABLE'
      throw error
    }
    const body = decodeBody(new Uint8Array(await response.arrayBuffer()))
    const parsed = parseFeedBody(body)
    // The feed drops leading zeros (`hk00005` -> `5.HK`), and several spellings can
    // point at one code (`0005.HK` and `5.HK`), so expand every requested spelling.
    const byFeedCode = new Map()
    for (const item of wanted) {
      const list = byFeedCode.get(item.feedCode) || []
      list.push(item.symbol)
      byFeedCode.set(item.feedCode, list)
    }
    const quotes = []
    for (const quote of parsed.quotes) {
      const feedCode = toFeedCode(quote.symbol)
      const requested = feedCode ? byFeedCode.get(feedCode) : null
      if (requested && requested.length) for (const symbol of requested) quotes.push({ ...quote, symbol })
      else quotes.push(quote)
    }
    const missing = wanted.filter((w) => !quotes.some((q) => q.symbol === w.symbol)).map((w) => w.symbol)
    return {
      quotes,
      unsupported,
      missing,
      missingDetail: [
        ...unsupported.map((symbol) => ({ symbol, reason: 'UNSUPPORTED' })),
        ...missing.map((symbol) => ({ symbol, reason: 'NO_DATA' })),
      ],
    }
  } catch (error) {
    if (error?.code === 'FEED_UNAVAILABLE') throw error
    const wrapped = new Error(
      error?.name === 'AbortError' ? `公开行情请求超时（${timeoutMs}ms）。` : `公开行情请求失败：${error?.message ?? error}`,
    )
    wrapped.code = error?.name === 'AbortError' ? 'FEED_TIMEOUT' : 'FEED_UNAVAILABLE'
    throw wrapped
  } finally {
    if (timer) clearTimeout(timer)
  }
}
