// Capital allocation between the short-term and long-term pools.
// The allocator agent may only change weights and standing directives; it can never
// place, size or amend an order. Every change is bounded, dated and audited.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expandHome } from './sdk.js'
import { defaultPoolsFile } from './format.js'
import { fxRate, toBase, toCurrency } from './fx.js'

let tmpCounter = 0

const VERSION = 1
export const POOL_IDS = ['short', 'long']
export const POOL_LABEL = { short: '短线池', long: '长线池', unassigned: '未归属', allocator: '策略调度' }

export const MIN_WEIGHT = 0.05
export const MAX_WEIGHT = 0.95
/** One decision may move a pool by at most this much, so a bad call cannot empty it in one step. */
export const MAX_STEP = 0.2
export const MAX_WEIGHT_CHANGES_PER_DAY = 1
export const MIN_RATIONALE = 8
export const MAX_RATIONALE = 800
export const MAX_NOTE = 200
export const MAX_FOCUS = 10
export const MAX_DECISIONS_KEPT = 50
/** Weight-change history outlives the display log: 400 days is far more than the daily cap needs. */
export const MAX_WEIGHT_CHANGE_DAYS = 400

const DAY_MS = 86_400_000

const DEFAULT_WEIGHTS = { short: 0.4, long: 0.6 }

function emptyDirective() {
  return { note: '', focus: [], maxNewPositions: null, at: null }
}

export function defaultPools() {
  return {
    version: VERSION,
    createdAt: new Date().toISOString(),
    weights: { ...DEFAULT_WEIGHTS },
    directives: { short: emptyDirective(), long: emptyDirective() },
    decisions: [],
    // Kept apart from `decisions` (which is capped for display): the daily
    // "one weight change per day" limit must not be forgettable by truncation.
    weightChanges: [],
  }
}

/** Retention for weight-change records; entries come back as ISO strings. */
function pruneWeightChanges(list, now = Date.now()) {
  const cutoff = now - MAX_WEIGHT_CHANGE_DAYS * DAY_MS
  const out = []
  for (const entry of Array.isArray(list) ? list : []) {
    const at = new Date(entry?.at).getTime()
    if (Number.isFinite(at) && at >= cutoff) out.push({ at: new Date(at).toISOString() })
  }
  return out
}

/** How many real weight changes happened on the local calendar day of `now`. */
export function weightChangesToday(state, now = Date.now()) {
  const today = localDay(now)
  return pruneWeightChanges(state?.weightChanges, now).filter(
    (entry) => localDay(new Date(entry.at).getTime()) === today,
  ).length
}

/** Local calendar day; the daily change limit is a human-day concept, not UTC. */
export function localDay(now = Date.now()) {
  return new Date(now).toDateString()
}

export function loadPools(file) {
  const target = expandHome(file) || defaultPoolsFile()
  const result = { file: target, state: defaultPools(), recovered: null, migrated: null }
  if (!existsSync(target)) return result
  try {
    const raw = JSON.parse(readFileSync(target, 'utf8'))
    if (!raw || raw.version !== VERSION || !raw.weights) throw new Error('unsupported pools file')
    const merged = { ...defaultPools(), ...raw }
    const weights = { ...DEFAULT_WEIGHTS, ...raw.weights }
    const finite = POOL_IDS.every((id) => Number.isFinite(weights[id]))
    const inRange = POOL_IDS.every((id) => weights[id] >= MIN_WEIGHT && weights[id] <= MAX_WEIGHT)
    const sumsToOne = Math.abs(POOL_IDS.reduce((sum, id) => sum + weights[id], 0) - 1) < 1e-9
    // A corrupted weights object used to flow straight into budgets (negative
    // or >1 weights). Fall back to the documented defaults instead.
    merged.weights = finite && inRange && sumsToOne ? weights : { ...DEFAULT_WEIGHTS }
    const symbolRe = /^[A-Z0-9][A-Z0-9._-]{0,19}\.(HK|US|SH|SZ)$/
    const sanitizeDirective = (rawDirective) => {
      const base = emptyDirective()
      const input = rawDirective && typeof rawDirective === 'object' ? rawDirective : {}
      const note = String(input.note ?? '').trim()
      base.note = note.slice(0, MAX_NOTE)
      const focus = Array.isArray(input.focus) ? input.focus : []
      base.focus = focus
        .map((symbol) => String(symbol || '').trim().toUpperCase())
        .filter((symbol) => symbolRe.test(symbol))
        .slice(0, MAX_FOCUS)
      const max = Number(input.maxNewPositions)
      base.maxNewPositions = Number.isInteger(max) && max >= 0 && max <= 20 ? max : null
      // Dropping `at` made the panel forget when the directive was last changed.
      base.at = typeof input.at === 'string' && input.at ? input.at : null
      return base
    }
    merged.directives = {
      short: sanitizeDirective(raw.directives?.short),
      long: sanitizeDirective(raw.directives?.long),
    }
    merged.decisions = Array.isArray(raw.decisions) ? raw.decisions.slice(-MAX_DECISIONS_KEPT) : []
    merged.weightChanges = Array.isArray(raw.weightChanges)
      ? pruneWeightChanges(raw.weightChanges)
      : pruneWeightChanges(
          // Old files only have the display log, which may already be truncated:
          // reusing it is the best available history, not "nothing happened".
          merged.decisions.filter((decision) => decision?.weightsChanged).map((decision) => ({ at: decision.at })),
        )
    result.state = merged
    return result
  } catch {
    try {
      result.recovered = `${target}.corrupt-${Date.now()}`
      renameSync(target, result.recovered)
    } catch {
      result.recovered = null
    }
    return result
  }
}

export function savePools(file, state) {
  const target = expandHome(file) || defaultPoolsFile()
  try {
    mkdirSync(path.dirname(target), { recursive: true })
    const tmp = `${target}.${process.pid}.${++tmpCounter}.tmp`
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(tmp, target)
    return true
  } catch {
    return false
  }
}

function ok(round) {
  return { ok: true, state: round }
}

function bad(code, message) {
  return { ok: false, code, message }
}

/**
 * Apply a proportional re-allocation and/or a directive update.
 * @param {object} state current pools state (not mutated)
 * @param {{weights?: {short:number,long:number}, directives?: object, rationale: string, now?: number}} input
 */
export function allocate(state, { weights = null, directives = null, rationale, confidence = null, now = Date.now() } = {}) {
  const reason = String(rationale ?? '').trim()
  if (reason.length < MIN_RATIONALE) {
    return bad('RATIONALE_REQUIRED', `必须写 rationale（至少 ${MIN_RATIONALE} 个字），说明为什么这样调。`)
  }
  if (reason.length > MAX_RATIONALE) return bad('RATIONALE_TOO_LONG', `rationale 最多 ${MAX_RATIONALE} 字。`)
  if (!weights && !directives) return bad('NOTHING_TO_CHANGE', '既没有给 weights，也没有给 directives，什么都不会改。')

  const next = JSON.parse(JSON.stringify(state))
  if (!Array.isArray(next.weightChanges)) next.weightChanges = []
  const changes = []
  let decisionAdded = false
  let weightsChanged = false

  if (weights) {
    const short = Number(weights.short)
    const long = Number(weights.long)
    if (!Number.isFinite(short) || !Number.isFinite(long)) {
      return bad('BAD_WEIGHT', 'weights 必须同时给出 short 和 long，且是数字。')
    }
    for (const [id, value] of [['short', short], ['long', long]]) {
      if (value < MIN_WEIGHT || value > MAX_WEIGHT) {
        return bad('BAD_WEIGHT', `${POOL_LABEL[id]}权重 ${value} 超出允许区间 [${MIN_WEIGHT}, ${MAX_WEIGHT}]。`)
      }
    }
    if (Math.abs(short + long - 1) > 1e-9) {
      return bad('WEIGHT_SUM', `两池权重之和必须等于 1，收到 ${(short + long).toFixed(4)}。`)
    }

    // A "change" that changes nothing is not a decision: it must not burn the
    // daily quota, otherwise a no-op call locks the allocator out for the day.
    const moved = Math.abs(short - next.weights.short) > 1e-9 || Math.abs(long - next.weights.long) > 1e-9
    if (moved) {
      const changesToday = weightChangesToday(next, now)
      if (changesToday >= MAX_WEIGHT_CHANGES_PER_DAY) {
        return bad(
          'DAILY_DECISION_LIMIT',
          `今天已经调过 ${changesToday} 次权重（上限 ${MAX_WEIGHT_CHANGES_PER_DAY} 次），明天再调；本轮只能改指令。`,
        )
      }

      const shortStep = Math.abs(short - next.weights.short)
      const longStep = Math.abs(long - next.weights.long)
      if (Math.max(shortStep, longStep) > MAX_STEP + 1e-9) {
        return bad(
          'STEP_TOO_LARGE',
          `单次调整幅度上限 ${MAX_STEP}（${MAX_STEP * 100} 个百分点），这次要动 ${(Math.max(shortStep, longStep) * 100).toFixed(1)} 个百分点。`,
        )
      }

      changes.push(
        `权重 ${(next.weights.short * 100).toFixed(0)}/${(next.weights.long * 100).toFixed(0)}` +
          ` → ${(short * 100).toFixed(0)}/${(long * 100).toFixed(0)}`,
      )
      next.decisions.push({
        at: new Date(now).toISOString(),
        weightsChanged: true,
        before: { ...next.weights },
        after: { short, long },
        rationale: reason,
        confidence: confidence === null ? null : Number(confidence),
      })
      next.weights = { short, long }
      // The counter lives outside `decisions` so display truncation cannot reset it.
      next.weightChanges = [...pruneWeightChanges(next.weightChanges, now), { at: new Date(now).toISOString() }]
      decisionAdded = true
      weightsChanged = true
    }
  }

  if (directives) {
    for (const id of POOL_IDS) {
      const patch = directives[id]
      if (!patch) continue
      if (patch.note !== undefined) {
        const note = String(patch.note).trim()
        if (note.length > MAX_NOTE) return bad('NOTE_TOO_LONG', `note 最多 ${MAX_NOTE} 字。`)
        next.directives[id].note = note
      }
      if (patch.focus !== undefined) {
        const focus = (Array.isArray(patch.focus) ? patch.focus : String(patch.focus).split(/[,，\s]+/))
          .map((s) => String(s).trim().toUpperCase())
          .filter(Boolean)
        if (focus.length > MAX_FOCUS) return bad('FOCUS_TOO_LONG', `focus 最多 ${MAX_FOCUS} 个标的。`)
        for (const symbol of focus) {
          if (!/^[A-Z0-9][A-Z0-9._-]{0,19}\.(HK|US|SH|SZ)$/.test(symbol)) {
            return bad('BAD_FOCUS', `focus 里的 ${symbol} 不像标的代码（形如 700.HK / AAPL.US）。`)
          }
        }
        next.directives[id].focus = focus
      }
      if (patch.maxNewPositions !== undefined) {
        if (patch.maxNewPositions === null) {
          next.directives[id].maxNewPositions = null
        } else {
          const value = Number(patch.maxNewPositions)
          if (!Number.isInteger(value) || value < 0 || value > 20) {
            return bad('BAD_MAX_POSITIONS', 'maxNewPositions 必须是 0 到 20 的整数（null 表示不限）。')
          }
          next.directives[id].maxNewPositions = value
        }
      }
      next.directives[id].at = new Date(now).toISOString()
      changes.push(`${POOL_LABEL[id]}指令已更新`)
    }
    if (changes.length && !decisionAdded) {
      next.decisions.push({
        at: new Date(now).toISOString(),
        weightsChanged: false,
        before: { ...next.weights },
        after: { ...next.weights },
        rationale: reason,
      })
      decisionAdded = true
    }
  }

  if (!decisionAdded) {
    return bad('WEIGHTS_UNCHANGED', '新权重和当前完全相同，没有改动，今天的调权次数也没有被占用。')
  }

  next.updatedAt = new Date(now).toISOString()
  if (next.decisions.length > MAX_DECISIONS_KEPT) next.decisions = next.decisions.slice(-MAX_DECISIONS_KEPT)
  next.weightChanges = pruneWeightChanges(next.weightChanges, now)
  return { ...ok(next), changes, weightsChanged }
}

/** Cash + mark-to-market value per currency. No FX conversion is invented. */
export function equityByCurrency(paperState, priceMap = {}) {
  const equity = {}
  for (const [currency, amount] of Object.entries(paperState.cash || {})) equity[currency] = Number(amount) || 0
  for (const position of Object.values(paperState.positions || {})) {
    if (!(position.quantity > 0)) continue
    // Shadow fills are calibration only: they must never move a pool's budget,
    // so both their cash and their assets stay out of equity.
    if ((position.book || 'paper') === 'shadow') continue
    const last = Number(priceMap[position.symbol]?.lastDone)
    const mark = Number.isFinite(last) && last > 0 ? last : position.avgCost
    equity[position.currency] = (equity[position.currency] || 0) + mark * position.quantity
  }
  // A short's proceeds are already sitting in cash, so the liability has to be
  // subtracted explicitly. Without this a 100k short looked like +100k of equity
  // and every downstream pool budget was overstated.
  for (const short of Object.values(paperState.shorts || {})) {
    if (!(short.quantity > 0)) continue
    if ((short.book || 'paper') === 'shadow') continue
    const last = Number(priceMap[short.symbol]?.lastDone)
    const mark = Number.isFinite(last) && last > 0 ? last : short.avgPrice
    equity[short.currency] = (equity[short.currency] || 0) - mark * short.quantity
  }
  return equity
}

/**
 * Amount an unfilled order still reserves. `order.notional` is the planned amount
 * written by the paper ledger; older orders only carry a limit price, and a market
 * order can carry neither — last price is then the only honest estimate, because
 * counting it as zero silently frees budget the order will still spend.
 */
export function restingNotionalOf(order, lastPrice = null) {
  if (!order) return 0
  const quantity = Math.abs(Number(order.quantity) || 0)
  const stored = Number(order.notional)
  if (Number.isFinite(stored) && stored > 0) return stored
  const limit = Number(order.limitPrice)
  if (Number.isFinite(limit) && limit > 0) return limit * quantity
  const last = Number(lastPrice)
  if (Number.isFinite(last) && last > 0) return last * quantity
  return 0
}

/**
 * Only a resting buy reserves pool budget: an unfilled sell is not spending money,
 * it is waiting to release a position. Same rule as `restingNotionalOf` consumers.
 */
export function isRestingBuy(order) {
  return String(order?.side || '').trim().toLowerCase() === 'buy'
}

/** Exposure each pool currently carries, per currency, including resting (unfilled) orders. */
export function usageByPool(paperState, priceMap = {}) {
  const usage = {}
  for (const id of [...POOL_IDS, 'unassigned']) usage[id] = { byCurrency: {}, symbols: [] }
  for (const position of Object.values(paperState.positions || {})) {
    if (!(position.quantity > 0)) continue
    if ((position.book || 'paper') === 'shadow') continue
    const id = POOL_IDS.includes(position.pool) ? position.pool : 'unassigned'
    const last = Number(priceMap[position.symbol]?.lastDone)
    const mark = Number.isFinite(last) && last > 0 ? last : position.avgCost
    const bucket = (usage[id].byCurrency[position.currency] ||= { marketValue: 0, resting: 0, notional: 0 })
    bucket.marketValue += mark * position.quantity
    usage[id].symbols.push(position.symbol)
  }
  // A short is real exposure too: its buy-back liability consumes the pool's
  // budget, and it occupies one of the pool's position slots.
  for (const short of Object.values(paperState.shorts || {})) {
    if (!(Number(short.quantity) > 0)) continue
    if ((short.book || 'paper') === 'shadow') continue
    const id = POOL_IDS.includes(short.pool) ? short.pool : 'unassigned'
    const last = Number(priceMap[short.symbol]?.lastDone)
    const mark = Number.isFinite(last) && last > 0 ? last : Number(short.avgPrice) || 0
    const bucket = (usage[id].byCurrency[short.currency] ||= { marketValue: 0, resting: 0, notional: 0 })
    bucket.marketValue += mark * Number(short.quantity || 0)
    if (!usage[id].symbols.includes(short.symbol)) usage[id].symbols.push(short.symbol)
  }
  for (const order of paperState.orders || []) {
    if (order.status !== 'New') continue
    if ((order.book || 'paper') === 'shadow') continue
    // A resting sell will free a position, not consume budget (and used to block buys).
    if (!isRestingBuy(order)) continue
    const id = POOL_IDS.includes(order.pool) ? order.pool : 'unassigned'
    const bucket = (usage[id].byCurrency[order.currency] ||= { marketValue: 0, resting: 0, notional: 0 })
    const last = Number(priceMap[order.symbol]?.lastDone)
    const amount = restingNotionalOf(order, Number.isFinite(last) && last > 0 ? last : null)
    bucket.resting += amount
    bucket.notional += amount
  }
  return usage
}

/** Budget, used and available per pool per currency. `weight` is a share of equity. */
export function budgetRows(state, equity, usage, fx = null) {
  const rows = []
  for (const id of POOL_IDS) {
    const weight = state.weights[id]
    const currencies = new Set([...Object.keys(equity), ...Object.keys(usage[id].byCurrency)])
    for (const currency of currencies) {
      const equityIn = Number(equity[currency]) || 0
      const budget = equityIn * weight
      const used = usage[id].byCurrency[currency] || { marketValue: 0, resting: 0, notional: 0 }
      const spent = used.marketValue + used.resting
      // Per-currency rows keep their old meaning (weight applied inside one
      // currency) so existing callers and tests do not change behaviour; the
      // portfolio-level answer is `poolBaseRows`, which converts everything to
      // one base currency first. `fxRate` null means "this currency has no rate"
      // and the base fields stay null rather than pretending the rate is 1.
      const rate = fx ? fxRate(fx, currency) : null
      rows.push({
        pool: id,
        currency,
        weight,
        equity: equityIn,
        budget,
        used: spent,
        marketValue: used.marketValue,
        resting: used.resting,
        notional: used.notional || used.resting,
        available: budget - spent,
        utilization: budget > 0 ? spent / budget : spent > 0 ? 1 : 0,
        base: fx ? fx.base : null,
        fxRate: rate,
        fxMissing: Boolean(fx) && rate === null,
        equityBase: rate === null ? null : equityIn * rate,
        budgetBase: rate === null ? null : budget * rate,
        usedBase: rate === null ? null : spent * rate,
        availableBase: rate === null ? null : (budget - spent) * rate,
      })
    }
  }
  return rows
}

/** How much of `currency` the pool may still commit. Null means "no equity known" (budget off). */
export function availableFor(rows, pool, currency) {
  const row = rows.find((r) => r.pool === pool && r.currency === currency)
  return row ? row.available : null
}

/**
 * Portfolio-level budget per pool, with every currency converted to one base.
 *
 * `budget = totalEquityBase × weight` is the reading the panel has always
 * advertised; the per-currency rows only looked equivalent while the account held
 * a single currency. `missing` lists currencies that could not be converted: the
 * totals then describe a *subset* of the account, so callers must treat the row
 * as unusable for sizing instead of quietly shrinking the budget.
 */
export function poolBaseRows(state, equity, usage, fx) {
  const rows = []
  for (const id of POOL_IDS) {
    const weight = Number(state?.weights?.[id])
    const missing = new Set()
    let equityBase = 0
    let usedBase = 0
    const currencies = new Set()
    for (const [currency, amount] of Object.entries(equity || {})) {
      currencies.add(currency)
      const rate = fxRate(fx, currency)
      const value = Number(amount) || 0
      if (rate === null) {
        missing.add(currency)
        continue
      }
      equityBase += value * rate
    }
    for (const [currency, bucket] of Object.entries(usage?.[id]?.byCurrency || {})) {
      currencies.add(currency)
      const rate = fxRate(fx, currency)
      if (rate === null) {
        // A held position in an unconvertible currency still consumes budget; if
        // it is skipped the pool would look emptier than it is.
        if ((Number(bucket?.marketValue) || 0) !== 0 || (Number(bucket?.resting) || 0) !== 0) missing.add(currency)
        continue
      }
      usedBase += ((Number(bucket?.marketValue) || 0) + (Number(bucket?.resting) || 0)) * rate
    }
    const budgetBase = Number.isFinite(weight) ? equityBase * weight : 0
    const availableBase = budgetBase - usedBase
    rows.push({
      pool: id,
      base: fx?.base || null,
      weight: Number.isFinite(weight) ? weight : null,
      currencies: [...currencies].sort(),
      equityBase,
      budgetBase,
      usedBase,
      availableBase,
      utilization: budgetBase > 0 ? usedBase / budgetBase : usedBase > 0 ? 1 : 0,
      missing: [...missing].sort(),
      // False when any held or unconvertible currency was left out of the sum.
      complete: missing.size === 0,
    })
  }
  return rows
}

/**
 * A pool's remaining base budget expressed in one currency, i.e. "how much of
 * this currency may the pool still commit".
 * @returns {{ok:true, value:number, rate:number} | {ok:false, code:'NO_FX_RATE'|'NO_POOL', base:string|null, missing:string[]}}
 */
export function availableInCurrency(baseRow, currency, fx) {
  if (!baseRow) return { ok: false, code: 'NO_POOL', base: fx?.base || null, missing: [] }
  const converted = toCurrency(baseRow.availableBase, currency, fx)
  if (converted === null || baseRow.complete === false) {
    return {
      ok: false,
      code: 'NO_FX_RATE',
      base: fx?.base || null,
      missing: baseRow.missing?.length ? baseRow.missing : [String(currency || '').toUpperCase()],
    }
  }
  return { ok: true, value: converted.value, rate: converted.rate }
}

/** Open positions that belong to a pool (symbols, not shares). */
export function openPositionsIn(paperState, pool) {
  const longs = Object.values(paperState?.positions || {}).filter(
    (position) => position.quantity > 0 && (position.book || 'paper') !== 'shadow' && (position.pool || 'unassigned') === pool,
  )
  const shorts = Object.values(paperState?.shorts || {}).filter(
    (short) => Number(short.quantity) > 0 && (short.book || 'paper') !== 'shadow' && (short.pool || 'unassigned') === pool,
  )
  return [...longs, ...shorts]
}

/**
 * The allocator's written directives are not decoration: a proposal has to obey
 * the focus list and the open-position cap of its own pool. `closing` marks a
 * trade the caller has already proved risk-reducing: an exit is not an entry, so
 * neither rule may refuse it (you must always be able to get out of a position
 * the allocator has since dropped from focus).
 * @returns {{ok:true, note:string|null, focus:string[], warnings:string[]} | {ok:false, code:string, message:string}}
 */
export function checkDirectives(state, { role, symbol, openCount = 0, unlimited = false, closing = false }) {
  if (!POOL_IDS.includes(role)) return { ok: false, code: 'BAD_ROLE', message: 'role 只能是 short 或 long。' }
  const directive = state?.directives?.[role] || {}
  const code = String(symbol || '').trim().toUpperCase()
  const focus = Array.isArray(directive.focus) ? directive.focus.map((s) => String(s).toUpperCase()) : []
  const warnings = []

  if (!unlimited && !closing && focus.length && code && !focus.includes(code)) {
    return {
      ok: false,
      code: 'FOCUS_MISMATCH',
      message: `${POOL_LABEL[role]}的指令只允许关注 ${focus.join('、')}，${code} 不在名单里；先让调度 Agent 调整 focus 或换标的。`,
    }
  }

  const capRaw = directive.maxNewPositions
  // Only an explicit number is a cap; null means "not set" (and 0 freezes the pool).
  if (!unlimited && !closing && capRaw !== null && capRaw !== undefined) {
    const cap = Number(capRaw)
    if (Number.isFinite(cap) && cap >= 0 && openCount >= cap) {
      return {
        ok: false,
        code: 'MAX_POSITIONS',
        message: `${POOL_LABEL[role]}最多同时持有 ${cap} 个新仓，当前已有 ${openCount} 个；先平仓再开新的。`,
      }
    }
  }
  if (focus.length && !code) warnings.push('本池有 focus 名单，但没有给标的。')

  return { ok: true, note: directive.note || null, focus, warnings }
}
