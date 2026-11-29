// What the broker account already has at risk, per currency.
//
// The plugin's own book only knows orders it submitted. Everything done in the
// broker's app is invisible: it does not consume the pipeline caps, it does not
// show up in pool utilisation, and it can quietly take an account past the budget
// the panel is displaying. This module reads the broker side (positions + live
// orders) and answers one question per currency: how much is already committed?
//
// It is deliberately a *soft* gate. Broker positions carry no pool attribution
// (capabilities.pools === 'advisory'), so overshoot is a warning; a hard refusal
// only happens when committed capital is already over the whole budget, where a
// new buy cannot be justified by any reading of the numbers.

/** Order states that still tie up buying power. */
const WORKING = new Set([
  'WaitToNew',
  'PendingSubmit',
  'Submitted',
  'New',
  'PartialFilled',
  'PartiallyFilled',
  'PendingCancel',
  'WaitToCancel',
  'PendingReplace',
  'WaitToReplace',
  'DelayedNotReported',
])

function num(value) {
  if (value === null || value === undefined || value === '') return Number.NaN
  const n = Number(value)
  return Number.isFinite(n) ? n : Number.NaN
}

function sideOf(order) {
  const raw = order?.side
  const text = typeof raw === 'string' ? raw.toLowerCase() : String(raw ?? '')
  if (text === 'buy' || text === '1' || text === 'b') return 'Buy'
  if (text === 'sell' || text === '2') return 'Sell'
  return null
}

function statusNameOf(order) {
  const raw = order?.status
  return typeof raw === 'string' ? raw : String(raw ?? '')
}

/**
 * @param {object} input
 * @param {Array} [input.positions] broker position rows (symbol, quantity, costPrice/avgCost)
 * @param {Array} [input.orders] broker order rows (only working ones count)
 * @param {Record<string, number>} [input.priceMap] symbol → last price
 * @param {(symbol:string)=>string} [input.currencyOf] symbol → currency
 * @returns {{byCurrency:Record<string,object>, currencies:string[], committed:number,
 *            heldValue:number, openBuyNotional:number, unpriced:string[], symbols:string[]}}
 */
export function brokerExposure({ positions, orders, priceMap, currencyOf } = {}) {
  const currency = typeof currencyOf === 'function' ? currencyOf : () => 'HKD'
  const prices = priceMap && typeof priceMap === 'object' ? priceMap : {}
  const byCurrency = {}
  const unpriced = []
  const symbols = new Set()

  const bucket = (code) => {
    const key = String(code || 'HKD').toUpperCase()
    if (!byCurrency[key]) byCurrency[key] = { heldValue: 0, openBuyNotional: 0, positions: 0, workingOrders: 0 }
    return byCurrency[key]
  }

  for (const row of Array.isArray(positions) ? positions : []) {
    if (!row || typeof row !== 'object') continue
    const symbol = String(row.symbol || row.code || '').trim().toUpperCase()
    const quantity = num(row.quantity ?? row.availableQuantity)
    if (!symbol || !Number.isFinite(quantity) || quantity === 0) continue
    symbols.add(symbol)
    const last = num(prices[symbol])
    const cost = num(row.costPrice ?? row.avgCost ?? row.averageCost)
    const price = Number.isFinite(last) ? last : cost
    if (!Number.isFinite(price)) {
      unpriced.push(symbol)
      continue
    }
    const b = bucket(currency(symbol))
    b.heldValue += Math.abs(quantity) * price
    b.positions += 1
  }

  for (const order of Array.isArray(orders) ? orders : []) {
    if (!order || typeof order !== 'object') continue
    // `open` is the normalised row's own verdict (lib/broker-orders.js); broker
    // shapes only carry a status, so fall back to the working set.
    if (order.open === false) continue
    if (order.open !== true && !WORKING.has(statusNameOf(order))) continue
    if (sideOf(order) !== 'Buy') continue
    const symbol = String(order.symbol || '').trim().toUpperCase()
    const filled = num(order.executedQuantity ?? order.filledQuantity ?? order.executed)
    const remaining = num(order.quantity) - (Number.isFinite(filled) ? filled : 0)
    if (!symbol || !(remaining > 0)) continue
    symbols.add(symbol)
    const last = num(prices[symbol])
    const limit = num(order.price)
    const price = Number.isFinite(limit) && limit > 0 ? limit : last
    if (!Number.isFinite(price)) {
      unpriced.push(symbol)
      continue
    }
    const b = bucket(currency(symbol))
    b.openBuyNotional += remaining * price
    b.workingOrders += 1
  }

  let heldValue = 0
  let openBuyNotional = 0
  for (const [code, b] of Object.entries(byCurrency)) {
    b.committed = b.heldValue + b.openBuyNotional
    heldValue += b.heldValue
    openBuyNotional += b.openBuyNotional
    byCurrency[code] = b
  }

  return {
    byCurrency,
    currencies: Object.keys(byCurrency).sort(),
    committed: heldValue + openBuyNotional,
    heldValue,
    openBuyNotional,
    unpriced: Array.from(new Set(unpriced)).slice(0, 20),
    symbols: Array.from(symbols).slice(0, 50),
  }
}

/**
 * Compare committed capital with what the pools say is allowed, per currency.
 * `budgets` is already converted to the currency (base budget × rate).
 *
 * `prospective` ({ currency, notional }) is the buy under consideration. It is
 * counted in `projected` — not in `committed` — so a proposal is refused when it
 * is *itself* what pushes the account over the budget, not only when the account
 * is already over. Without it, projected equals committed and pending is 0.
 *
 * VERDICT MEANING
 *   ok      projected ≤ budget
 *   over    projected > budget: this buy cannot be justified
 *   unknown no budget for that currency (no px rate or no pool weight)
 */
export function exposureGate({ exposure, budgets, prospective = null } = {}) {
  const rows = []
  const byCurrency = exposure?.byCurrency || {}
  const codes = Array.from(new Set([...Object.keys(byCurrency), ...Object.keys(budgets || {})])).sort()
  const pendingCurrency = String(prospective?.currency || '').toUpperCase()
  const pendingNotional = Number(prospective?.notional)
  const pending =
    pendingCurrency && Number.isFinite(pendingNotional) && pendingNotional > 0
      ? { currency: pendingCurrency, notional: pendingNotional }
      : null
  for (const code of codes) {
    const committed = Number(byCurrency[code]?.committed) || 0
    const extra = pending && pending.currency === code ? pending.notional : 0
    const projected = committed + extra
    const raw = budgets?.[code]
    const budget = Number(raw)
    if (raw === null || raw === undefined || !Number.isFinite(budget) || budget <= 0) {
      rows.push({
        currency: code,
        committed,
        pending: extra,
        projected,
        budget: null,
        verdict: 'unknown',
        headroom: null,
      })
      continue
    }
    rows.push({
      currency: code,
      committed,
      pending: extra,
      projected,
      budget,
      verdict: projected > budget ? 'over' : 'ok',
      headroom: budget - projected,
    })
  }
  const blocking = rows.filter((row) => row.verdict === 'over')
  const withPending = blocking.some((row) => row.pending > 0)
  return {
    rows,
    blocking,
    any: blocking.length > 0,
    label: blocking.length
      ? `券商持仓＋未成交买入${withPending ? '（含本笔）' : ''}已超出预算：${blocking
          .map((row) => `${row.currency} 超 ${Math.round(row.projected - row.budget)}`)
          .join('，')}`
      : '券商持仓与未成交买入都在预算内。',
  }
}

/** One paragraph for the panel's pool card. */
export function describeExposure(exposure, gate) {
  if (!exposure || !exposure.currencies?.length) return '券商账户没有可计价的持仓或未成交买入。'
  const parts = exposure.currencies.map((code) => {
    const row = (gate?.rows || []).find((item) => item.currency === code)
    // Without a gate (the tool-side callers) the amount still has to be right:
    // fall back to what the exposure itself computed, not to zero.
    const own = exposure.byCurrency?.[code]
    const committed = Number(row?.committed ?? own?.committed ?? 0)
    // `over` can come from the pending buy rather than from what is already
    // committed; only the latter is an overshoot the panel can print.
    const suffix = row && row.verdict === 'over' && committed > row.budget ? `（超预算 ${Math.round(committed - row.budget)}）` : ''
    return `${code} ${Math.round(committed)}${suffix}`
  })
  const tail = exposure.unpriced?.length ? `；${exposure.unpriced.join('、')} 没有价格，未计入` : ''
  return `券商账户已占用：${parts.join('，')}${tail}。`
}
