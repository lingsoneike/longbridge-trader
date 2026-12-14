import { cliResearchTrades } from '../cli.js'
import { sessionState, SESSIONS } from '../market.js'

const windowMs = 60_000
const invalidScope = () => new Error('请指定当前模拟模式下已启用且仅含一只港股的团队计划。')

// The CLI does not echo the symbol in trades. Only accept the response to
// one fixed-symbol request. Never borrow timestamps from quote or kline.
function tick(row, symbol, fetchedAt) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || 'error' in row ||
      ('symbol' in row && row.symbol !== symbol) || typeof row.time !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u.test(row.time) ||
      typeof row.price !== 'string' || !/^(?:0|[1-9]\d{0,6})(?:\.\d{1,6})?$/u.test(row.price) ||
      Number(row.price) <= 0 || typeof row.volume !== 'string' || !/^[1-9]\d{0,14}$/u.test(row.volume) ||
      typeof row.type !== 'string') return null
  const at = Date.parse(row.time)
  if (!Number.isSafeInteger(at) || at <= 0 || at > fetchedAt || new Date(at).toISOString() !== row.time.replace('Z', '.000Z')) return null
  return { at, price: row.price, volume: Number(row.volume), regular: row.type === '' }
}

export function assessTape(rows, symbol, fetchedAt, holidays) {
  const session = at => sessionState('HK', at, { holidays })
  const current = session(fetchedAt)
  const result = { source: 'longbridge-cli-trades', symbol, fetchedAt, session: current.session,
    windowMs, orderAuthority: false, state: 'invalid', ticks: [] }
  if (!Array.isArray(rows) || rows.length > 2) return result
  if (!rows.length) return { ...result, state: 'missing' }
  const ticks = Array.from(rows, row => tick(row, symbol, fetchedAt))
  if (ticks.some(t => !t) || (ticks.length === 2 && ticks[0].at > ticks[1].at)) return result
  const state = !current.open ? 'closed'
    : ticks.some(t => fetchedAt - t.at > windowMs) ? 'stale'
    : ticks.some(t => !session(t.at).open || !t.regular) ? 'outside'
    : ticks.length !== 2 || ticks[0].at === ticks[1].at ? 'insufficient' : 'recent'
  if (state !== 'recent') return { ...result, state, ticks }
  // Clip the useful lifetime at lunch or close, even if the worker was
  // launched only seconds before the boundary. HK is UTC+8 year-round.
  const sessionEnd = Math.floor(fetchedAt / 86400000) * 86400000 + (current.minutes < 720 ? 4 : 8) * 3600000
  return { ...result, state, ticks, validUntil: Math.min(ticks[0].at + windowMs, sessionEnd - 1) }
}

export function createResearchTape({ resolve, settings, read = cliResearchTrades, now = Date.now }) {
  let busy = false
  function scope(pipeline, mode) {
    if (settings.paperOnly !== true || !['paper','broker-paper'].includes(mode) ||
        typeof pipeline !== 'string' || !/^PL\d{6,32}$/u.test(pipeline) ||
        !Array.isArray(settings.allowedMarkets) || !settings.allowedMarkets.includes('HK')) throw invalidScope()
    const { plan, crew, epoch } = resolve(pipeline, mode) || {}
    if (plan?.id !== pipeline || plan.enabled !== true || plan.crewRequired !== true || crew?.enabled !== true ||
        crew.pipeline !== pipeline || !Array.isArray(plan.markets) || !plan.markets.includes('HK') || plan.currency !== 'HKD' ||
        !Array.isArray(plan.symbols) || plan.symbols.length !== 1 || typeof plan.symbols[0] !== 'string' ||
        !/^\d{1,5}\.HK$/u.test(plan.symbols[0])) throw invalidScope()
    return { symbol: plan.symbols[0], key: JSON.stringify([epoch, crew.id, crew.updatedAt, plan.updatedAt, plan.symbols]) }
  }
  return async function researchTape(pipeline, mode, signal) {
    const { symbol, key } = scope(pipeline, mode)
    if (busy) throw new Error('正在读取团队逐笔成交，请稍后再查。')
    signal?.throwIfAborted()
    busy = true
    try {
      const start = now()
      let rows, failure = settings.useCli === true ? 'unavailable' : 'disabled'
      if (settings.useCli === true) {
        try { rows = await read(symbol, { binary: settings.cliPath, timeoutMs: settings.quoteTimeoutMs, signal }) }
        catch { failure = 'unavailable' } // No stderr, account information or partial response.
      }
      signal?.throwIfAborted()
      if (scope(pipeline, mode).key !== key) throw invalidScope()
      const fetchedAt = now()
      if (!Number.isSafeInteger(fetchedAt) || fetchedAt < start) throw invalidScope()
      const data = assessTape(rows, symbol, fetchedAt, settings.marketHolidays)
      return { mode, pipeline, ...data, state: rows === undefined ? failure : data.state }
    } finally { busy = false }
  }
}

// Tool output only. Keep all blockers, not just the first one at fetch time.
// Re-check freshness after the asynchronous read without fetching more data.
export function diagnoseTape(data, checkedAt, holidays) {
  if (!Number.isSafeInteger(checkedAt) || checkedAt < data.fetchedAt) throw new Error('读取后的时间异常，无法核实成交时效。')
  const session = at => sessionState('HK', at, { holidays })
  const current = session(checkedAt), blockers = [], { ticks } = data
  if (!current.open) blockers.push('closed')
  if (['disabled','unavailable','invalid','missing'].includes(data.state)) blockers.push(data.state)
  else {
    if (ticks.length < 2) blockers.push('short')
    if (ticks.length === 2 && ticks[0].at === ticks[1].at) blockers.push('sameSecond')
    if (ticks.some(t => checkedAt - t.at > windowMs)) blockers.push('stale')
    if (ticks.some(t => !t.regular)) blockers.push('special')
    if (ticks.some(t => !session(t.at).open)) blockers.push('outside')
    if (data.state === 'recent' && !(checkedAt <= data.validUntil)) blockers.push('expired')
  }
  const midnight = Date.parse(current.date + 'T00:00:00+08:00')
  const nextOpenToday = ['pre','break'].includes(current.session) ? SESSIONS.HK
    .map(([minute]) => midnight + minute * 60000).find(at => at > checkedAt && session(at).open) ?? null : null
  const usable = data.state === 'recent' && blockers.length === 0
  const diagnosis = { checkedAt, session:current.session, nextOpenToday, blockers, usable,
    remainingMs:usable ? data.validUntil - checkedAt : null }
  if (data.state !== 'recent' || usable) return { ...data, diagnosis }
  const { validUntil, ...historical } = data
  return { ...historical, state:current.open ? 'stale' : 'closed', diagnosis }
}

export function describeTape(data) {
  const states = { closed:'非连续交易时段，仅供历史参考', stale:'成交已超过 60 秒', insufficient:'缺少两个不同时间的成交',
    outside:'含特殊成交或非连续交易时段记录', recent:'两笔普通成交均在最近 60 秒内', invalid:'记录未通过校验',
    missing:'没有返回成交', disabled:'长桥 CLI 未启用', unavailable:'未能读取成交' }
  const time = ms => new Date(ms + 8 * 3600000).toISOString().slice(0,19).replace('T',' ')
  const detail = data.diagnosis, notes = []
  if (detail) {
    const phases = { pre:'盘前', open:'连续交易时段', break:'午休', post:'盘后', closed:'休市' }
    const why = { short:'只有一笔', sameSecond:'两笔在同一秒', stale:'有成交已超过 60 秒', special:'含特殊成交',
      outside:'有成交不在连续交易时段', expired:'读取后已失效' }
    const reasons = detail.blockers.filter(key => key !== data.state).map(key => why[key]).filter(Boolean)
    notes.push(`按配置日历，香港时间 ${time(detail.checkedAt)} 为${phases[detail.session]}。` + (reasons.length ? reasons.join('，') + '。' : ''))
    if (detail.nextOpenToday) notes.push(`当日下一段连续交易从香港时间 ${time(detail.nextOpenToday)} 开始，届时仍需两笔不同秒的近期普通成交。`)
    if (detail.usable) notes.push(`仅在核对时满足双笔条件，最晚有效至香港时间 ${time(data.validUntil)}；不表示已启动研究。`)
  }
  return [`${data.pipeline} · ${data.symbol} · ${states[data.state]}。`,
    ...notes,
    ...data.ticks.map(t => `${time(t.at)}${t.regular ? '' : '（特殊成交）'} · 成交价 ${t.price} · 成交量 ${t.volume}`),
    `数据来源：长桥证券逐笔成交，香港时间 ${time(data.fetchedAt)} 读取。不是实时报价，不用于下单。`].join('\n')
}
