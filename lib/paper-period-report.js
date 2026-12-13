// Read-only projection of a PaperLedger snapshot. Do not call mark(), sweep(),
// persistedOrders() or use cumulative state.realized (mixed currencies/books).
const DAY = 86_400_000
const UTC8 = 8 * 3_600_000
const dateKey = ms => new Date(ms + UTC8).toISOString().slice(0, 10)
const pipelineId = id => typeof id === 'string' && id.trim() ? id : null

// Ledger dates are timestamped instants, not host-local date strings.
function stamp(value) {
  return typeof value === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN
}

function bucket(map, currency, pipeline) {
  const key = pipeline === undefined ? currency : JSON.stringify([currency, pipeline])
  if (!map.has(key)) map.set(key, {
    currency, ...(pipeline === undefined ? {} : { pipeline }),
    fills: 0, buys: 0, sells: 0, turnover: 0, fees: 0, realized: 0,
  })
  return map.get(key)
}

// A subtotal with any unknown component is unknown, not the sum of the rest.
function add(row, field, value, warnings) {
  if (row[field] === null) return
  if (!Number.isFinite(value) || !Number.isFinite(row[field] + value)) {
    row[field] = null
    warnings.add('成交额、费用或已实现损益存在缺项，相应合计不可用。')
  } else row[field] += value
}

function record(order, currencyRows, pipelineRows, warnings, details, last) {
  const { currency, side, realizedByPipeline: split } = order
  const total = bucket(currencyRows, currency)
  const byOwner = id => bucket(pipelineRows, currency, id)
  const submitter = byOwner(pipelineId(order.pipeline))
  // A resting order's notional is the unfilled reservation; fees is the last
  // slice only. _recordFill accumulates the true values in these two fields.
  const sliced = order.partialAt != null || order.status !== 'Filled'
  const notional = sliced ? order.filledNotional : order.filledNotional ?? order.notional
  const fees = sliced ? order.feesTotal : order.feesTotal ?? order.fees?.total
  for (const row of [total, submitter]) {
    row.fills++
    if (side === 'Buy') row.buys++
    else row.sells++
    add(row, 'turnover', notional > 0 ? notional : null, warnings)
    add(row, 'fees', fees >= 0 ? fees : null, warnings)
  }

  // sweep() sets effect=Buy without writing realizedPnl when opening a long.
  // Buy alone is insufficient: it could be a short cover.
  const openingBuy = side === 'Buy' && order.effect === 'Buy' && !split && order.realizedPnl === undefined
  const realized = openingBuy ? 0 : order.realizedPnl
  add(total, 'realized', realized, warnings)
  // Keep the newest 50 qualifying orders, not 50 raw ledger entries. Never
  // export the order object (it can carry an operator's note and ticket data).
  const index = details.findIndex(item => item.last <= last)
  if (index >= 0 || details.length < 50) {
    details.splice(index < 0 ? details.length : index, 0, {
      last, currency, side, quantity: order.filledQuantity, partial: order.status !== 'Filled',
      id: /^P\d{1,16}$/.test(order.id) ? order.id : null,
      symbol: typeof order.symbol === 'string' && /^[A-Z0-9.-]{1,20}\.(HK|US|SH|SZ)$/.test(order.symbol) ? order.symbol : null,
      fees: Number.isFinite(fees) && fees >= 0 ? fees : null,
      realized: Number.isFinite(realized) ? realized : null,
    })
    if (details.length > 50) details.pop()
  }
  if (split == null) {
    add(submitter, 'realized', realized, warnings)
    return
  }
  const parts = typeof split === 'object' && !Array.isArray(split) ? Object.entries(split) : []
  if (parts.length && parts.every(([id, value]) => pipelineId(id) && Number.isFinite(value)) &&
      Number.isFinite(realized) && Math.abs(parts.reduce((sum, [, value]) => sum + value, 0) - realized) < 1e-6) {
    for (const [id, value] of parts) add(byOwner(id), 'realized', value, warnings)
  } else {
    warnings.add('管线损益归属无法核对，相关损益列入未归属。')
    add(byOwner(null), 'realized', realized, warnings)
  }
}

// No per-order execution journal exists to decide which duplicate is authoritative.
function duplicateIds(orders) {
  const seen = new Set(), duplicates = new Set()
  for (const order of orders) {
    if (order?.book !== 'paper') continue
    if (seen.has(order.id)) duplicates.add(order.id)
    seen.add(order.id)
  }
  return duplicates
}

function period(state, start, now, duplicates) {
  const currencies = new Map(), pipelines = new Map(), warnings = new Set(), details = []
  if (state) {
    const opened = stamp(state.createdAt)
    if (!Number.isFinite(opened) || opened > start) warnings.add('账本起始时间未覆盖或无法确认覆盖整个周期，仅统计留存记录。')
    for (const order of state.orders) {
      if (order?.book === 'shadow') continue
      if (!order || typeof order !== 'object') {
        warnings.add('账本中有无法识别的记录，已排除。')
        continue
      }
      const full = order.status === 'Filled'
      if (!full && !(order.filledQuantity > 0)) continue
      const last = stamp(full ? order.filledAt : order.partialAt)
      if (last < start) continue
      if (!Number.isFinite(last)) {
        warnings.add('有成交时间缺失或无效的记录，无法归期，已排除。')
        continue
      }
      // Only the LAST partial timestamp survives. Never post earlier days'
      // accumulated fees or P&L on the day of the final execution.
      const created = stamp(order.createdAt)
      if ((!full || order.partialAt != null) && !(created >= start && created <= last && last <= now)) {
        warnings.add('部分成交可能跨期，缺少逐笔时间，已排除无法拆分的订单；合计不完整。')
        continue
      }
      if (last > now) continue
      if (typeof order.id !== 'string' || !order.id.trim() || duplicates.has(order.id)) {
        warnings.add('有订单号缺失或重复，无法核对，相关订单已排除；合计不完整。')
        continue
      }
      if (order.book !== 'paper' || (order.mode != null && order.mode !== 'paper') ||
          !['HKD', 'USD', 'CNH'].includes(order.currency) || !['Buy', 'Sell'].includes(order.side) ||
          !['Filled', 'New', 'Expired', 'Cancelled'].includes(order.status) ||
          !Number.isFinite(order.filledQuantity) || order.filledQuantity <= 0) {
        warnings.add('有账本类型、币种或成交字段无法确认的记录，已排除；合计不完整。')
        continue
      }
      record(order, currencies, pipelines, warnings, details, last)
    }
  }
  return {
    start: dateKey(start), end: dateKey(now), byCurrency: [...currencies.values()],
    byPipeline: [...pipelines.values()], warnings: [...warnings], details,
    omitted: [...currencies.values()].reduce((n, row) => n + row.fills, 0) - details.length,
  }
}

/** Current Shanghai calendar day and Monday-to-date. The caller supplies the
 * snapshot clock (epoch milliseconds or Date) so repeated reads are identical. */
export function paperPeriodReport(paper, { now } = {}) {
  const ms = now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(ms) || !Number.isFinite(new Date(ms + UTC8).getTime())) throw new RangeError('报告需要有效的截止时间')
  const today = Math.floor((ms + UTC8) / DAY) * DAY - UTC8
  const monday = today - ((new Date(today + UTC8).getUTCDay() + 6) % 7) * DAY
  const available = !paper?.loadProblem && !paper?.recovered && Array.isArray(paper?.state?.orders)
  const state = available ? paper.state : null
  const duplicates = duplicateIds(state?.orders ?? [])
  return {
    available, asOf: new Date(ms).toISOString(), timeZone: 'Asia/Shanghai',
    day: period(state, today, ms, duplicates), week: period(state, monday, ms, duplicates),
    notes: available ? [
      '仅本地模拟成交，不含影子单；北京时间自然日、周一至今。按有成交的订单计数，不跨币种相加。',
      '活动和费用按订单管线，已实现损益按账本归属，已含相关交易成本，不重复扣费。',
      '不含分红、持仓浮盈及收益率；无记录不代表零收益。',
    ] : ['本地模拟账本不可用或曾异常恢复，暂不报告。'],
  }
}
