// Recompute paper cash from filled orders and compare it with the stored pot.
//
// The ledger already treats cash as authoritative. This check is the independent
// arithmetic: initial cash plus every sell's proceeds minus every buy's cost and
// fees must land on the stored number. A gap means a fill was double-counted, a
// fee was dropped, or the file was edited by hand.
const CENT = 0.01

function num(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export function cashCheck({ state, initialCash, tolerance = CENT } = {}) {
  const expected = { ...(initialCash || {}) }
  const rows = new Map()
  let fills = 0
  for (const order of Array.isArray(state?.orders) ? state.orders : []) {
    const quantity = num(order.filledQuantity)
    if (!(quantity > 0)) continue
    const currency = order.currency || 'HKD'
    const notional = num(order.filledNotional) || num(order.avgFillPrice) * quantity || num(order.price) * quantity
    // Cumulative fees win for multi-fill orders; older fills store the full fee in fees.total.
    const fee = num(order.feesTotal) || num(order.fees?.total) || num(order.commission)
    if (!rawBucket(expected, currency)) expected[currency] = 0
    expected[currency] += order.side === 'Buy' ? -(notional + fee) : notional - fee
    fills += 1
  }
  const actual = state?.cash || {}
  const currencies = new Set([...Object.keys(expected), ...Object.keys(actual)])
  const byCurrency = []
  let ok = true
  for (const currency of currencies) {
    const want = num(expected[currency])
    const have = num(actual[currency])
    const diff = Math.round((have - want) * 100) / 100
    if (Math.abs(diff) > tolerance) ok = false
    byCurrency.push({ currency, expected: Math.round(want * 100) / 100, actual: Math.round(have * 100) / 100, diff })
  }
  return { ok, byCurrency, fills }
}

function rawBucket(bucket, currency) {
  return Object.prototype.hasOwnProperty.call(bucket, currency)
}

export function describeCashCheck(result) {
  if (!result) return '现金对账：还没有可核对的模拟账本。'
  if (!result.fills) return '现金对账：账本里还没有成交，跳过。'
  if (result.ok) return `现金对账：一致（${result.fills} 笔成交重算后与账本现金相同）。`
  const bad = result.byCurrency.filter((row) => Math.abs(row.diff) > CENT)
  return (
    '[CASH_MISMATCH] 现金对账不一致：' +
    bad.map((row) => `${row.currency} 账本 ${row.actual}，按成交重算 ${row.expected}（差 ${row.diff}）`).join('；') +
    '。账本可能被手工改过或有成交未记账；先别在该币种继续下单。'
  )
}
