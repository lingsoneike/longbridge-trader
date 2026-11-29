// Currency translation for pool budgets.
//
// Why this module exists: a pool weight is a share of *equity*, but the ledger
// keeps cash and positions per currency. Two wrong readings were possible before
// it existed — summing HKD and USD amounts as if they were the same unit, or
// applying the weight separately inside each currency. With a portfolio split
// across HKD/USD/CNH, "55% in the long pool" then meant something different from
// what anyone reading the panel would assume.
//
// Rules, chosen so a missing rate can never flatter a budget:
//  - `rates[C]` is "1 unit of C is worth rates[C] base units".
//  - a currency without a rate is *unknown*, never silently treated as 1:1;
//    `equityInBase` reports it in `missing` and the pool layer refuses to size
//    an order in that currency instead of letting it through.
//  - the builtin table is a static, deliberately coarse fallback and is labelled
//    `source: 'builtin'` so the panel can say the numbers are indicative.

export const DEFAULT_BASE_CURRENCY = 'HKD'

// Static. A live FX feed would add a network dependency to every panel refresh
// for a number that moves the budget by a fraction of a percent; operators who
// care about the exact rate put it in config.
export const BUILTIN_FX_RATES = { HKD: 1, USD: 7.8, CNH: 1.08, CNY: 1.08 }

/**
 * @param {{base?:string, rates?:object}|null} raw
 * @returns {{base:string, rates:object, source:'config'|'builtin', at:string}}
 */
export function normalizeFx(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const base =
    typeof source.base === 'string' && source.base.trim() ? source.base.trim().toUpperCase() : DEFAULT_BASE_CURRENCY
  const given = source.rates && typeof source.rates === 'object' ? source.rates : null
  const rates = {}
  if (given) {
    for (const [currency, value] of Object.entries(given)) {
      const rate = Number(value)
      if (Number.isFinite(rate) && rate > 0) rates[String(currency).toUpperCase()] = rate
    }
  } else {
    Object.assign(rates, BUILTIN_FX_RATES)
  }
  // The base is 1 by definition; a config that says otherwise is contradictory.
  rates[base] = 1
  return {
    base,
    rates,
    // No builtin top-up once the caller supplied a table: an omitted currency
    // must stay visible as "no rate" rather than borrow a stale default.
    source: given ? 'config' : 'builtin',
    at: new Date().toISOString(),
  }
}

/** Base units per one unit of `currency`, or null when the rate is unknown. */
export function fxRate(fx, currency) {
  const code = String(currency || '').toUpperCase()
  if (!code || !fx || !fx.rates) return null
  const rate = Number(fx.rates[code])
  return Number.isFinite(rate) && rate > 0 ? rate : null
}

/** @returns {{value:number, rate:number}|null} */
export function toBase(amount, currency, fx) {
  const n = Number(amount)
  const rate = fxRate(fx, currency)
  if (rate === null || !Number.isFinite(n)) return null
  return { value: n * rate, rate }
}

/** @returns {{value:number, rate:number}|null} */
export function toCurrency(amountBase, currency, fx) {
  const n = Number(amountBase)
  const rate = fxRate(fx, currency)
  if (rate === null || !Number.isFinite(n)) return null
  return { value: n / rate, rate }
}

/**
 * Total equity in the base currency plus what could not be translated.
 * `total` covers only the known currencies — never a 1:1 guess.
 */
export function equityInBase(equity, fx) {
  const byCurrency = {}
  const missing = []
  let total = 0
  for (const [currency, amount] of Object.entries(equity || {})) {
    const n = Number(amount) || 0
    const converted = toBase(n, currency, fx)
    if (converted === null) {
      byCurrency[currency] = { amount: n, rate: null, value: null }
      missing.push(currency)
      continue
    }
    byCurrency[currency] = { amount: n, rate: converted.rate, value: converted.value }
    total += converted.value
  }
  return { base: fx?.base || DEFAULT_BASE_CURRENCY, total, byCurrency, missing: missing.sort() }
}

/** One line for tool output and panel hints. */
export function describeFx(fx) {
  if (!fx) return '未配置汇率'
  const pairs = Object.entries(fx.rates)
    .filter(([currency]) => currency !== fx.base)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, rate]) => `1 ${currency} = ${Number(rate).toFixed(4)} ${fx.base}`)
  const source = fx.source === 'builtin' ? '内置静态汇率' : '配置汇率'
  return `${source}（基准 ${fx.base}）：${pairs.length ? pairs.join('，') : '只有基准币种'}`
}
