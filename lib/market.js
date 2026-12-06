// Trading sessions, tick sizes and board lots.
//
// Why this exists: every order path used to treat "we have a last price" as
// "the market is open". That let a paper order fill at 03:00 with yesterday's
// close, and let a live order be submitted into a closed exchange where it sat
// as a stale GTC order. A quote is not a session.
//
// No holiday calendar ships with this plugin (it would rot within a year):
// `marketHolidays` in the config is the place for exchange holidays. Weekends
// are always closed, and a session outside the windows below is always closed.

export const MARKET_TZ = {
  HK: 'Asia/Hong_Kong',
  US: 'America/New_York',
  CN: 'Asia/Shanghai',
}

export const MARKET_CURRENCY = { HK: 'HKD', US: 'USD', CN: 'CNH' }
export const CURRENCY_MARKET = { HKD: 'HK', USD: 'US', CNH: 'CN' }

/** Local exchange time windows, minutes from midnight. */
export const SESSIONS = {
  HK: [
    [9 * 60 + 30, 12 * 60],
    [13 * 60, 16 * 60],
  ],
  US: [[9 * 60 + 30, 16 * 60]],
  CN: [
    [9 * 60 + 30, 11 * 60 + 30],
    [13 * 60, 15 * 60],
  ],
}

const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

const formatters = new Map()

function formatterFor(timeZone) {
  let hit = formatters.get(timeZone)
  if (hit) return hit
  hit = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  formatters.set(timeZone, hit)
  return hit
}

export function normalizeMarket(value) {
  const raw = String(value || '').trim().toUpperCase()
  if (raw === 'HK' || raw === 'US' || raw === 'CN') return raw
  if (raw === 'SH' || raw === 'SZ' || raw === 'CNH' || raw === 'CNY') return 'CN'
  if (raw === 'HKD') return 'HK'
  if (raw === 'USD') return 'US'
  return null
}

export function marketOfCurrency(currency) {
  return CURRENCY_MARKET[String(currency || '').trim().toUpperCase()] || null
}

/** Exchange-local wall clock for one instant. */
export function marketClock(market, now = Date.now()) {
  const resolved = normalizeMarket(market)
  if (!resolved) return { market: null, open: false, phase: 'unknown', reason: '未知市场' }
  const zone = MARKET_TZ[resolved]
  const parts = formatterFor(zone).formatToParts(new Date(now))
  const get = (type) => parts.find((p) => p.type === type)?.value ?? ''
  const year = get('year')
  const month = get('month')
  const day = get('day')
  const weekday = get('weekday')
  const hour = Number(get('hour'))
  const minute = Number(get('minute'))
  const dow = WEEKDAY_INDEX[weekday] ?? 0
  const date = `${year}-${month}-${day}`
  const minutes = hour * 60 + minute
  return {
    market: resolved,
    timeZone: zone,
    date,
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    minutes,
    weekday: dow,
    weekend: dow === 0 || dow === 6,
  }
}

function resolveTimeZone(marketOrTz) {
  const raw = String(marketOrTz ?? '').trim()
  if (!raw) return null
  const market = normalizeMarket(raw)
  if (market) return MARKET_TZ[market]
  try {
    // Throws RangeError for an unknown zone, which is exactly the check we need.
    formatterFor(raw)
    return raw
  } catch {
    return null
  }
}

/** Offset of one IANA zone at one instant, in milliseconds. */
function zoneOffsetMs(instant, timeZone) {
  const parts = formatterFor(timeZone).formatToParts(new Date(instant))
  const get = (type) => Number(parts.find((part) => part.type === type)?.value)
  const stamp = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
  return stamp - Math.floor(instant / 1000) * 1000
}

function parseWallClock(text) {
  const match = /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})(?:[T ]([0-9]{1,2}):([0-9]{2})(?::([0-9]{2})(?:[.]([0-9]{1,3}))?)?)?$/.exec(
    text,
  )
  if (!match) return null
  const [, year, month, day, hour = '0', minute = '0', second = '0', fraction = '0'] = match
  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
    second: Number(second),
    millisecond: Number(fraction.padEnd(3, '0')),
  }
}

/**
 * Turn an exchange wall clock ("2026-11-28 15:59:00") into a real epoch.
 * `marketOrTz` is a market code (HK/US/CN) or an IANA zone. Without one the
 * string is read as host-local time so old call sites keep their meaning.
 */
export function parseExchangeTime(text, marketOrTz) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  if (/(?:Z|[+-][0-9]{2}:?[0-9]{2})$/i.test(raw)) {
    const parsed = Date.parse(raw.replace(' ', 'T'))
    return Number.isFinite(parsed) ? parsed : null
  }
  const wall = parseWallClock(raw)
  if (!wall) return null
  const zone = resolveTimeZone(marketOrTz)
  if (!zone) {
    return new Date(
      wall.year,
      wall.month - 1,
      wall.day,
      wall.hour,
      wall.minute,
      wall.second,
      wall.millisecond,
    ).getTime()
  }
  // The first guess reads the wall clock as UTC; the zone offset at that instant
  // corrects it. A second pass covers the hour around a DST transition.
  const guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second, wall.millisecond)
  let stamp = guess - zoneOffsetMs(guess, zone)
  stamp = guess - zoneOffsetMs(stamp, zone)
  return stamp
}

function holidaySet(holidays, market) {
  const value = holidays?.[market]
  if (!value) return null
  const list = Array.isArray(value) ? value : [value]
  return new Set(list.map((item) => String(item?.date ?? item).slice(0, 10)))
}

const EARLY_CLOSE_MINUTES = { US: 13 * 60, HK: 12 * 60 }

function dateKeyOf(value) {
  return String(value?.date ?? value ?? '').slice(0, 10)
}

/** Day-of-month of the nth weekday in a month (UTC math, no dependency). */
function nthWeekdayOfMonth(year, month, weekday, nth) {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  return 1 + ((weekday - firstDow + 7) % 7) + (nth - 1) * 7
}

function builtinEarlyClose(market, date, weekday) {
  if (weekday === 0 || weekday === 6) return null
  const [year, month, day] = String(date).split('-').map(Number)
  if (market === 'US') {
    // NYSE half days: July 3, the day after Thanksgiving, and Christmas Eve.
    const thanksgiving = nthWeekdayOfMonth(year, 11, 4, 4)
    if (month === 11 && day === thanksgiving + 1) return EARLY_CLOSE_MINUTES.US
    if (month === 7 && day === 3) return EARLY_CLOSE_MINUTES.US
    if (month === 12 && day === 24) return EARLY_CLOSE_MINUTES.US
    return null
  }
  if (market === 'HK') {
    // HKEX half days: Christmas Eve and New Year's Eve. Lunar New Year's Eve is
    // also a half day but follows the lunar calendar, so list those years in
    // `earlyClose` instead of guessing them here.
    if (month === 12 && day === 24) return EARLY_CLOSE_MINUTES.HK
    if (month === 12 && day === 31) return EARLY_CLOSE_MINUTES.HK
    return null
  }
  return null
}

function customEarlyClose(table, market, date) {
  if (!table) return null
  if (Array.isArray(table)) {
    const hit = table.find((item) => dateKeyOf(item) === date)
    return hit === undefined ? null : hit
  }
  if (typeof table !== 'object') return null
  const scoped = table[market]
  if (scoped !== undefined) {
    const hit = customEarlyClose(scoped, market, date)
    if (hit !== null) return hit
  }
  for (const [key, value] of Object.entries(table)) {
    if (key === market) continue
    if (dateKeyOf(key) === date) return value ?? true
  }
  return null
}

function earlyCloseMinutes(spec, fallback) {
  if (spec === true || spec === null || spec === undefined) return fallback
  if (typeof spec === 'number' && Number.isFinite(spec) && spec > 0) return spec
  const raw = typeof spec === 'object' ? spec.close ?? spec.time ?? spec.at : spec
  const match = /^([0-9]{1,2}):([0-9]{2})$/.exec(String(raw ?? '').trim())
  return match ? Number(match[1]) * 60 + Number(match[2]) : fallback
}

function earlyCloseInfo(market, clock, table) {
  const custom = customEarlyClose(table, market, clock.date)
  const builtin = builtinEarlyClose(market, clock.date, clock.weekday)
  if (custom === null && builtin === null) return null
  const close = earlyCloseMinutes(custom, builtin ?? EARLY_CLOSE_MINUTES[market] ?? null)
  if (!(close > 0)) return null
  const at = `${String(Math.floor(close / 60)).padStart(2, '0')}:${String(close % 60).padStart(2, '0')}`
  return { close, at }
}

/** Session state for one market at one instant. */
export function sessionState(market, now = Date.now(), { holidays = null, earlyClose = null } = {}) {
  const clock = marketClock(market, now)
  if (!clock.market) return { ...clock, session: 'unknown', open: false, reason: '未知市场', earlyClose: false, earlyCloseAt: null }
  if (clock.weekend) return { ...clock, session: 'closed', open: false, reason: '周末休市', earlyClose: false, earlyCloseAt: null }
  const closed = holidaySet(holidays, clock.market)
  if (closed?.has(clock.date)) return { ...clock, session: 'closed', open: false, reason: '节假日休市', earlyClose: false, earlyCloseAt: null }
  const early = earlyCloseInfo(clock.market, clock, earlyClose)
  const windows = (SESSIONS[clock.market] || [])
    .map(([start, end]) => [start, early ? Math.min(end, early.close) : end])
    .filter(([start, end]) => end > start)
  if (!windows.length) {
    return { ...clock, session: 'closed', open: false, reason: '该市场没有配置交易时段', earlyClose: Boolean(early), earlyCloseAt: early?.at ?? null }
  }
  let phase = 'post'
  for (let index = 0; index < windows.length; index += 1) {
    const [start, end] = windows[index]
    if (clock.minutes < start) {
      phase = index === 0 ? 'pre' : 'break'
      break
    }
    if (clock.minutes < end) {
      phase = 'open'
      break
    }
  }
  let reason =
    phase === 'open' ? null : phase === 'pre' ? '尚未开盘' : phase === 'break' ? '午间休市' : '已经收盘'
  if (phase === 'post' && early) reason = `提前收盘（${early.at} 收盘）`
  return { ...clock, session: phase, open: phase === 'open', reason, earlyClose: Boolean(early), earlyCloseAt: early?.at ?? null }
}

export function isMarketOpen(market, now = Date.now(), options = {}) {
  return sessionState(market, now, options).open
}

/** Exchange-local date key: the day a daily quota belongs to. */
export function tradingDayKey(marketOrCurrency, now = Date.now()) {
  const market = normalizeMarket(marketOrCurrency) || marketOfCurrency(marketOrCurrency) || 'HK'
  return marketClock(market, now).date
}

/** Tick size ladder, by market and price. Used to round simulated fills. */
export function tickSize(market, price) {
  const resolved = normalizeMarket(market)
  const value = Number(price)
  if (!Number.isFinite(value) || value <= 0) return 0
  if (resolved === 'US') return value >= 1 ? 0.01 : 0.0001
  if (resolved === 'CN') return 0.01
  // HKEX tick table (HKD price bands).
  if (value < 0.25) return 0.001
  if (value < 0.5) return 0.005
  if (value < 10) return 0.01
  if (value < 20) return 0.02
  if (value < 100) return 0.05
  if (value < 200) return 0.1
  if (value < 500) return 0.2
  if (value < 1000) return 0.5
  if (value < 2000) return 1
  if (value < 5000) return 2
  return 5
}

export function roundToTick(market, price) {
  const tick = tickSize(market, price)
  if (!(tick > 0)) return Number(price)
  // These tick sizes use literal decimals. log10 loses a digit for .05 and .005.
  const decimals = String(tick).split('.')[1]?.length ?? 0
  return Number((Math.round(Number(price) / tick) * tick).toFixed(decimals))
}

/**
 * Board lot. HK stocks trade in per-symbol lots (100 for 700.HK, 500 for 5.HK...),
 * so an unknown lot must not be guessed: the caller passes the lot from the quote
 * or the `boardLots` config, and `null` means "unknown, do not fabricate".
 */
export function boardLot(symbol, { quote = null, config = null } = {}) {
  const fromQuote = Number(quote?.lotSize)
  if (Number.isInteger(fromQuote) && fromQuote > 0) return fromQuote
  const table = config?.boardLots
  const upper = String(symbol || '').toUpperCase()
  const fromConfig = Number(table?.[upper] ?? table?.[upper.split('.')[0]])
  if (Number.isInteger(fromConfig) && fromConfig > 0) return fromConfig
  const market = normalizeMarket(upper.split('.').pop())
  if (market === 'HK') return null
  if (market === 'CN') return 100
  return 1
}

/** Human sentence for a closed market, shared by every order path. */
export function describeSession(state) {
  if (!state || state.open) return ''
  const label = { HK: '港股', US: '美股', CN: 'A股' }[state.market] || state.market
  return `${label}当前不在交易时段（${state.reason || '休市'}，交易所时间 ${state.time || '--:--'}）`
}
