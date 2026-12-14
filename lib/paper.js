// Paper-trading ledger: deterministic fills against real quotes, persisted as JSON.
// This is a simulation, not a broker account: there is no T+1 settlement, no FX
// conversion and no margin model beyond a flat haircut on shorts.
//
// Two things it does model because the calibration agent depends on them:
// full per-market transaction costs (stamp duty is 10bp per side in HK — leaving
// it out made every simulated round trip look profitable) and corporate actions
// (a 1:2 split used to look like a -50% day and trip the stop-loss).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { expandHome } from './sdk.js'
import { defaultPaperFile } from './format.js'
import { applySlippage, estimateFees, marketKey } from './costs.js'
import { appendFillDay, rescaleFillDays } from './paper-fill-days.js'
import {
  DEFAULT_PARTICIPATION_RATE,
  crossesQueue,
  volumeBaseline,
  volumeDayKey,
  volumeRoom,
} from './fill-model.js'
import { marketOfCurrency, roundToTick, sessionState } from './market.js'

const VERSION = 3
const DEFAULT_CASH = { HKD: 1_000_000, USD: 100_000, CNH: 500_000 }
/** Shorts post this much of their notional as collateral. */
export const SHORT_MARGIN_RATIO = 0.5
/** Pools the strategy allocator splits capital between. `unassigned` = pre-pool history. */
export const POOL_IDS = ['short', 'long', 'unassigned']

export function currencyOf(symbol) {
  const upper = String(symbol || '').toUpperCase()
  if (upper.endsWith('.HK')) return 'HKD'
  if (upper.endsWith('.US')) return 'USD'
  if (upper.endsWith('.SH') || upper.endsWith('.SZ')) return 'CNH'
  return 'USD'
}

/** Back-compat shorthand; the real fee model lives in costs.js. */
export function estimateCommission(notional, market = 'HK') {
  return estimateFees({ market, side: 'BUY', quantity: 1, price: Math.abs(Number(notional) || 0) }).commission
}

function emptyLedger() {
  return {
    version: VERSION,
    createdAt: new Date().toISOString(),
    seq: 0,
    cash: { ...DEFAULT_CASH },
    realized: { short: 0, long: 0, unassigned: 0 },
    positions: {},
    // Open short positions, keyed by symbol. Kept apart from `positions` so the
    // long-side cost-basis maths never has to reason about a negative quantity.
    shorts: {},
    orders: [],
    adjustments: [],
  }
}

/** v1 ledgers predate pools; v2 predates shorts and corporate actions. */
export function managedPaperShape(raw) {
  const object = value => value && typeof value === 'object' && !Array.isArray(value)
  return object(raw) && Number.isSafeInteger(raw.seq) && raw.seq >= 0 &&
    object(raw.cash) && Object.keys(raw.cash).length > 0 && Object.values(raw.cash).every(Number.isFinite) &&
    object(raw.positions) && Object.values(raw.positions).every(object) &&
    Array.isArray(raw.orders) && raw.orders.every(order => object(order) && typeof order.id === 'string') &&
    (raw.version !== VERSION || (object(raw.shorts) && Object.values(raw.shorts).every(object) &&
      Array.isArray(raw.adjustments) && raw.adjustments.every(object))) &&
    (raw.version === 1 || raw.version === 2 || raw.version === VERSION)
}

function migrate(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (raw.version === VERSION) return raw
  if (raw.version !== 2 && raw.version !== 1) return null
  const next = { ...raw, version: VERSION, realized: { short: 0, long: 0, unassigned: 0, ...(raw.realized || {}) } }
  next.shorts = next.shorts && typeof next.shorts === 'object' ? next.shorts : {}
  next.adjustments = Array.isArray(next.adjustments) ? next.adjustments : []
  for (const order of next.orders || []) if (!order.pool) order.pool = 'unassigned'
  for (const position of Object.values(next.positions || {})) {
    if (!position.pool) position.pool = 'unassigned'
    // Realized PnL used to live only on positions; fold it into the total so it is not lost.
    if (raw.version === 1 && position.realizedPnl) next.realized.unassigned += position.realizedPnl
  }
  return next
}

export function normalizePool(value) {
  const raw = String(value || '').trim().toLowerCase()
  return raw === 'short' || raw === 'long' ? raw : 'unassigned'
}

/**
 * Which evidence tier paid for this position. Realized PnL is split by these
 * shares, so "do filings make money and forum posts lose it" is answerable.
 * Shares are absolute quantities of the *current* position.
 */
export function tierShares(position) {
  const current = position.tierQty && typeof position.tierQty === 'object' ? position.tierQty : null
  if (current) {
    const kept = {}
    for (const [tier, qty] of Object.entries(current)) if (qty > 1e-9) kept[tier] = qty
    if (Object.keys(kept).length) return kept
  }
  return { [position.evidenceTier || 'none']: position.quantity }
}

function addTierQty(position, quantity, tier) {
  const shares = tierShares(position)
  const key = tier || 'none'
  shares[key] = (shares[key] || 0) + quantity
  // A fresh position starts at quantity 0, which seeds a zero bucket; drop empties
  // so a later sell never reports "none" alongside the tier that actually paid.
  for (const [name, qty] of Object.entries(shares)) if (!(qty > 1e-9)) delete shares[name]
  position.tierQty = shares
}

function scaleTierQty(position, soldQuantity) {
  const shares = tierShares(position)
  const total = Object.values(shares).reduce((sum, v) => sum + v, 0) || 1
  const keep = Math.max(0, (total - soldQuantity) / total)
  const next = {}
  for (const [tier, qty] of Object.entries(shares)) {
    const left = qty * keep
    if (left > 1e-9) next[tier] = left
  }
  position.tierQty = next
  return shares
}

/** Add one slice's tier split into an existing split. */
function mergeRealized(existing, addition) {
  const out = { ...(existing || {}) }
  for (const [tier, amount] of Object.entries(addition || {})) out[tier] = (Number(out[tier]) || 0) + Number(amount)
  return out
}

/** Split a realized amount across the tiers that funded the position. */
function splitRealized(shares, realized) {
  const total = Object.values(shares).reduce((sum, v) => sum + v, 0)
  if (!(total > 0)) return { none: realized }
  const out = {}
  for (const [tier, qty] of Object.entries(shares)) out[tier] = (realized * qty) / total
  return out
}

/**
 * Old ledgers predate attribution: positions have no openedAt and no tier
 * buckets. Backfill from the fills that built them so time stops and per-tier
 * PnL work on existing books instead of silently skipping those positions.
 */

/** Rolling confidence of a position: quantity-weighted over its buys. */
function addConfidence(position, quantity, claimed, snapshot) {
  const qty = Number(quantity) || 0
  const next = Number.isFinite(Number(claimed)) ? Number(claimed) : null
  if (next !== null) {
    const prevQty = Number(position.quantity) || 0
    const prev = Number.isFinite(Number(position.confidenceAvg)) ? Number(position.confidenceAvg) : null
    const total = prevQty + qty
    position.confidenceAvg = total > 0 ? ((prev === null ? next : prev) * prevQty + next * qty) / total : next
  }
  const extra = Array.isArray(snapshot) ? snapshot : []
  if (extra.length) {
    const merged = [...(Array.isArray(position.evidenceSnapshot) ? position.evidenceSnapshot : []), ...extra]
    const seen = new Set()
    const kept = []
    for (const item of merged) {
      const key = `${item?.site || ''}|${item?.tier || ''}`
      if (seen.has(key)) continue
      seen.add(key)
      kept.push({ tier: item?.tier, freshness: item?.freshness, site: item?.site, direction: item?.direction })
    }
    position.evidenceSnapshot = kept.slice(-6)
  }
}

function backfillPositions(state) {
  for (const [symbol, position] of Object.entries(state.positions || {})) {
    if (!position || !(position.quantity > 0)) continue
    const buys = (state.orders || []).filter((o) => o.symbol === symbol && o.side === 'Buy' && o.status === 'Filled')
    if (!position.book) position.book = buys.some((o) => o.book === 'shadow') ? 'shadow' : 'paper'
    if (!position.openedAt && buys.length) {
      const first = buys.map((o) => o.filledAt).filter(Boolean).sort()[0]
      if (first) position.openedAt = first
    }
    if (!position.pipeline) {
      const attributed = buys.filter((o) => o.pipeline).map((o) => o.pipeline)
      if (attributed.length) position.pipeline = attributed.at(-1)
    }
    if (!position.tierQty) {
      const buckets = {}
      for (const fill of buys) {
        const tier = fill.evidenceTier || 'none'
        buckets[tier] = (buckets[tier] || 0) + (fill.filledQuantity || fill.quantity || 0)
      }
      const total = Object.values(buckets).reduce((sum, v) => sum + v, 0)
      if (total > 0) {
        // Scale to the surviving quantity so a partially sold position keeps honest shares.
        const scale = position.quantity / total
        for (const [tier, qty] of Object.entries(buckets)) buckets[tier] = qty * scale
        position.tierQty = buckets
      } else {
        position.tierQty = { [position.evidenceTier || 'none']: position.quantity }
      }
    }
  }
  return state
}

// For read-only monitoring and retrospective checks. Never call _load(): its
// recovery path can rename a broken file. Compare JSON values, not bytes;
// saves drop undefined properties and loading can backfill old positions.
export function matchesPaperReplay(paper) {
  if (!paper || !('file' in paper)) return false
  try {
    const raw = JSON.parse(readFileSync(paper.file, 'utf8'))
    if (!managedPaperShape(raw) || raw.createdAt !== paper.state.createdAt) return false
    const durable = migrate(raw)
    durable.realized = { ...emptyLedger().realized, ...durable.realized }
    const current = JSON.parse(JSON.stringify(paper.state))
    if (isDeepStrictEqual(durable,current)) return true
    // Match the loader only for old position metadata, not orders or cash.
    return isDeepStrictEqual({ ...durable, positions:current.positions },current) &&
      isDeepStrictEqual(backfillPositions(durable).positions,current.positions)
  } catch { return false }
}

// Unique temp names: overlapping tool calls must not share a tmp file.
let saveCounter = 0

export class PaperLedger {
  constructor(file, initialCash, { strict = false, expectExisting = false } = {}) {
    this.file = expandHome(file) || defaultPaperFile()
    this.initialCash = { ...DEFAULT_CASH, ...(initialCash || {}) }
    const existed = existsSync(this.file)
    this.strict = strict
    this.loadProblem = !existed && expectExisting ? 'PAPER_LEDGER_MISSING' : null
    this.state = this._load()
    // A brand-new ledger starts from the configured capital. Before this, only
    // reset() honoured paperInitialCash, so a fresh install always showed the
    // hard-coded 1,000,000 HKD regardless of the plugin setting.
    if (!existed && !this.loadProblem) {
      this.state.cash = { ...this.initialCash }
      this.save()
    }
  }

  _load() {
    try {
      if (existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, 'utf8'))
        if (this.strict && !managedPaperShape(raw)) throw new Error('Invalid managed paper ledger')
        const migrated = migrate(raw)
        if (migrated) {
          const merged = { ...emptyLedger(), ...migrated }
          merged.realized = { ...emptyLedger().realized, ...(migrated.realized || {}) }
          this.migratedFrom = raw.version !== VERSION ? raw.version : null
          return backfillPositions(merged)
        }
        this.migratedFrom = null
      }
    } catch {
      if (this.strict) {
        this.loadProblem = 'PAPER_LEDGER_INVALID'
        const fresh = emptyLedger()
        fresh.cash = { ...this.initialCash }
        return fresh
      }
      // Keep the corrupt file for inspection instead of silently overwriting it.
      try {
        this.recovered = `${this.file}.corrupt-${Date.now()}`
        renameSync(this.file, this.recovered)
      } catch {
        this.recovered = null
      }
    }
    this.migratedFrom = null
    const fresh = emptyLedger()
    // Recovery must keep the configured starting capital, not silently fall back
    // to the built-in defaults.
    fresh.cash = { ...this.initialCash }
    return fresh
  }

  /**
   * Persist the ledger. Throws `[PERSIST_FAILED]` instead of returning false:
   * a swallowed write error reported a fill that a restart then forgot, and the
   * next process re-used the ticket budget it never actually spent.
   */
  persistedOrders() {
    if (this.loadProblem) return null
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'))
      return managedPaperShape(raw) ? raw.orders : null
    } catch {
      return null
    }
  }

  save() {
    if (this.loadProblem) {
      throw Object.assign(new Error('受管模拟账本不可用，请核对文件并重启。'), { code: this.loadProblem })
    }
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.${process.pid}.${++saveCounter}-${Date.now().toString(36)}.tmp`
      writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8')
      renameSync(tmp, this.file)
      return true
    } catch (error) {
      if (this.strict) this.loadProblem = 'PAPER_LEDGER_WRITE_FAILED'
      throw Object.assign(
        new Error(`[PERSIST_FAILED] 模拟盘账本写盘失败（${this.file}）：${error.message}`),
        { code: 'PERSIST_FAILED' },
      )
    }
  }

  /** Write, but never throw: used by mark-to-market refreshes, which are not trades. */
  safeSave() {
    try {
      this.save()
      return null
    } catch (error) {
      console.warn('[paper]', error.message)
      return error.message
    }
  }

  reset() {
    this.state = emptyLedger()
    this.state.cash = { ...this.initialCash }
    this.save()
  }

  cashOf(currency) {
    return this.state.cash[currency] ?? 0
  }

  cashTotalIn(currency) {
    // No FX table in the simulation: report each currency separately instead of inventing rates.
    return { [currency]: this.cashOf(currency) }
  }

  positions() {
    return Object.values(this.state.positions).filter((p) => p.quantity > 0)
  }

  openOrders(symbol) {
    return this.state.orders.filter((o) => o.status === 'New' && (!symbol || o.symbol === symbol))
  }

  _nextId() {
    this.state.seq += 1
    return `P${String(this.state.seq).padStart(6, '0')}`
  }

  /**
   * A symbol belongs to exactly one pool. Resting orders count too: otherwise a
   * long buy could rest while the short pool already holds the same name and the
   * fill would silently cross pools.
   * @returns {string|null} conflict message, or null when the pool is clean
   */
  _poolConflict(symbol, pool) {
    const label = (id) => (id === 'short' ? '短线' : id === 'long' ? '长线' : '未归属')
    const held = this.state.positions[symbol]
    if (held && held.quantity > 0 && (held.pool || 'unassigned') !== pool) {
      return `${symbol} 已由${label(held.pool || 'unassigned')}池持有，不能在同一标的上跨池交易；请先清仓或换标的。`
    }
    // A short is a position too: without this check one pool could hold the long
    // while another opened the short, and the PnL attribution would silently split.
    const short = this.state.shorts?.[symbol]
    if (short && short.quantity > 0 && (short.pool || 'unassigned') !== pool) {
      return `${symbol} 的空头属于${label(short.pool || 'unassigned')}池，不能在同一标的上跨池交易；请先平空。`
    }
    const resting = this.openOrders(symbol).find((o) => (o.pool || 'unassigned') !== pool)
    if (resting) {
      return `${symbol} 在${label(resting.pool || 'unassigned')}池还有一张未成交挂单（${resting.id}），同一标的不能跨池同时挂单；请先撤单。`
    }
    return null
  }

  /**
   * Public form of the pool guard, so a proposal can be refused before a ticket
   * is even created.
   */
  poolConflict(symbol, pool) {
    return this._poolConflict(symbol, normalizePool(pool))
  }

  /**
   * Place a simulated order.
   * @param {object} req
   * @param {string} req.symbol
   * @param {'Buy'|'Sell'} req.side
   * @param {number} req.quantity
   * @param {'LO'|'MO'} req.orderType
   * @param {number} [req.price]
   * @param {{lastDone:number}} [req.quote]
   * @param {Date} [req.now]
   * @param {{open:boolean, reason?:string}} [req.session] exchange session, when the caller already has it
   * @param {string[]} [req.holidays]
   * @param {number} [req.slippageBps]
   * @param {number} [req.orderTtlMs]
   * @param {'paper'|'shadow'} [req.book]
   * @param {boolean} [req.allowShort]
   * @param {number} [req.participationRate] share of traded volume the order may take
   */
  place(req) {
    if (this.loadProblem) return { ok: false, code: this.loadProblem, message: '受管模拟账本不可用，请核对文件并重启。' }
    const now = req.now instanceof Date ? req.now : new Date(req.now || Date.now())
    // The library is callable directly (tests, future tools), so the broker-side
    // quantity check must live here too: negative shares used to create a cash credit.
    const lots = Number(req.quantity)
    if (!Number.isInteger(lots) || lots <= 0) {
      return { ok: false, code: 'BAD_QUANTITY', message: `quantity 必须是正整数，收到 ${req.quantity}。` }
    }
    // Every downstream branch compares with 'Buy'/'Sell' exactly; a lowercase or
    // misspelled side slipped past the cash/position guards and rested forever
    // as a dead order that sweep could never fill or cancel.
    if (req.side !== 'Buy' && req.side !== 'Sell') {
      return { ok: false, code: 'BAD_SIDE', message: `side 只能是 Buy 或 Sell，收到 ${req.side}。` }
    }
    // currencyOf() falls back to USD for anything it does not recognise, which
    // would quietly book a Tokyo name as a US trade and charge SEC/TAF fees on it.
    // The symbol suffix has to be one this model knows before anything else runs.
    const suffix = String(req.symbol || '').toUpperCase().match(/\.(HK|US|SH|SZ)$/)
    if (!suffix) {
      return {
        ok: false,
        code: 'UNKNOWN_MARKET',
        message: `${req.symbol} 的交易所后缀不是 HK/US/SH/SZ 之一，认不出市场；模拟盘不按猜出来的费率成交。`,
      }
    }
    const currency = currencyOf(req.symbol)
    const market = marketOfCurrency(currency)
    // The fee model only knows HK/US/CN. Without a schedule the fill would either
    // be mischarged or crash mid-fill; refuse before any state is touched.
    if (!market || !marketKey(market)) {
      return {
        ok: false,
        code: 'UNKNOWN_MARKET',
        message: `没有 ${req.symbol} 所属市场的成本模型（只有 HK / US / CN），拒绝在模拟盘里按猜出来的费率成交。`,
      }
    }
    // A quote is not a session. Without this check a paper order filled at 03:00
    // against yesterday's close, and a resting order filled whenever a quote
    // happened to refresh over a weekend.
    const session = req.session || sessionState(market, now.getTime(), { holidays: req.holidays })
    // A missing last price is NOT zero: Number(null) === 0 and Number.isFinite(0)
    // is true, which used to fill buy orders at 0.00 (free shares) and MO orders
    // at whatever the caller did not pass. Require a real quote > 0.
    const rawLast = Number(req.quote?.lastDone)
    const last = Number.isFinite(rawLast) && rawLast > 0 ? rawLast : null
    const isMarket = String(req.orderType).toUpperCase() === 'MO'
    const limit = Number(req.price)
    // A limit order without a usable price used to rest with limitPrice=null and
    // sweep skipped it forever; refuse it at the door instead.
    if (!isMarket && !(Number.isFinite(limit) && limit > 0)) {
      return { ok: false, code: 'BAD_PRICE', message: `限价单必须带正的 price，收到 ${req.price}。` }
    }
    const slippageBps = Number.isFinite(Number(req.slippageBps)) ? Number(req.slippageBps) : 5

    const dayKey = volumeDayKey(now.getTime())
    const dayVolume = Number(req.quote?.volume)
    let fillPrice = Number.NaN
    if (session.open && last !== null) {
      // Crossing the spread costs something: fills used to land exactly on the
      // last price, which is the one price that never actually traded.
      const slipped = roundToTick(market, applySlippage(last, { side: req.side, bps: slippageBps }))
      if (isMarket) {
        fillPrice = slipped
      } else if (req.side === 'Buy' && limit >= last) {
        fillPrice = Math.min(limit, slipped)
      } else if (req.side === 'Sell' && limit <= last) {
        fillPrice = Math.max(limit, slipped)
      }
    }

    // Participation limit on an immediately marketable order: the simulated book
    // cannot absorb more than a slice of what actually traded today. Rather than
    // filling the whole clip against an imaginary book, the order is turned into a
    // resting limit order (or refused for MO, which promises "now").
    // A quote that reports volume 0 is an answer: nothing traded, so there is
    // nothing to participate in. Checking only `dayVolume > 0` treated that answer
    // as "unknown" and filled the whole clip against an empty book.
    let volumeBlocked = false
    if (Number.isFinite(fillPrice)) {
      const room = volumeRoom({
        quantity: lots,
        volume: req.quote?.volume,
        baseline: 0,
        participationRate: req.participationRate,
      })
      if (room.known && room.room < lots) volumeBlocked = true
    }
    if (volumeBlocked) fillPrice = Number.NaN

    const id = this._nextId()
    const base = {
      id,
      symbol: req.symbol,
      side: req.side,
      // Always the validated integer. Keeping the raw value let a caller pass a
      // numeric string and have position math concatenate instead of adding.
      quantity: lots,
      orderType: req.orderType,
      limitPrice: Number.isFinite(limit) && limit > 0 ? limit : null,
      // Planned notional of a resting order; pipeline budgets count it until the
      // order is filled or cancelled (a null here used to mean "exposure 0").
      notional: Number.isFinite(limit) && limit > 0 ? limit * lots : null,
      currency,
      pool: normalizePool(req.pool),
      createdAt: now.toISOString(),
      mode: 'paper',
      // Attribution: which ticket authorised this fill and which evidence backed it.
      ticketId: req.ticketId ? String(req.ticketId) : null,
      ...(req.teamIntentKey ? { teamIntentKey: String(req.teamIntentKey) } : {}),
      ...(req.teamProtection ? { teamProtection: req.teamProtection } : {}),
      role: req.role ? String(req.role) : normalizePool(req.pool),
      evidenceIds: Array.isArray(req.evidenceIds) ? req.evidenceIds.slice(0, 20) : [],
      evidenceTier: req.evidenceTier ? String(req.evidenceTier) : 'none',
      reason: req.reason ? String(req.reason) : null,
      // Which pipeline (sub-quota of the pool) owns this fill.
      pipeline: req.pipeline ? String(req.pipeline) : null,
      // Books: a `shadow` fill is a live-mode proposal that fell below the
      // confidence floor and was routed to the paper book instead. It never
      // touches a broker and keeps its own result stream for calibration.
      book: req.book === 'shadow' ? 'shadow' : 'paper',
      evidenceSnapshot: Array.isArray(req.evidenceSnapshot) ? req.evidenceSnapshot.slice(0, 6) : [],
      claimedConfidence: Number.isFinite(Number(req.claimedConfidence)) ? Number(req.claimedConfidence) : null,
    }

    if (!Number.isFinite(fillPrice)) {
      if (isMarket) {
        if (volumeBlocked) {
          return {
            ok: false,
            code: 'VOLUME_LIMIT',
            message:
              `模拟盘：${req.symbol} 当日成交量 ${dayVolume} 股，按参与率上限最多成交 ` +
              `${volumeRoom({ quantity: lots, volume: req.quote?.volume, participationRate: req.participationRate }).room} 股，` +
              `这张市价单 ${lots} 股无法一次成交；改限价单分批挂，或调大 participationRate。`,
          }
        }
        return session.open
          ? { ok: false, code: 'NO_QUOTE', message: `模拟盘拿不到 ${req.symbol} 的最新价，市价单无法成交。` }
          : {
              ok: false,
              code: 'MARKET_CLOSED',
              message: `模拟盘：${market} 当前不在交易时段（${session.reason || '休市'}），市价单不能成交。`,
            }
      }
      // Resting orders now carry a TTL and reserve their cash. Without either, a
      // months-old GTC order could still fill, and five resting buys could each
      // look affordable while only one of them ever could be.
      const ttl = Number.isFinite(Number(req.orderTtlMs)) && Number(req.orderTtlMs) > 0 ? Number(req.orderTtlMs) : 8 * 3_600_000
      const reservation = limit * lots + estimateFees({ market, side: 'BUY', quantity: lots, price: limit }).total
      if (req.side === 'Buy' && this.availableCash(currency) < reservation) {
        return {
          ok: false,
          code: 'INSUFFICIENT_CASH',
          message:
            `模拟盘 ${currency} 可用现金不足（含未成交挂单的冻结额）：这张挂单需要 ${reservation.toFixed(2)}，` +
            `可用 ${this.availableCash(currency).toFixed(2)}。`,
        }
      }
      // The same ownership/conflict checks as an immediate fill: a restricted
      // order must not park cash for hours and then be silently skipped by sweep.
      const restingHeld = this.state.positions[req.symbol]
      const restingConflict = this._poolConflict(req.symbol, base.pool)
      if (restingConflict) return { ok: false, code: 'POOL_CONFLICT', message: restingConflict }
      if (restingHeld && (restingHeld.book || 'paper') !== base.book) {
        return {
          ok: false,
          code: 'BOOK_CONFLICT',
          message: `${req.symbol} 的持仓在 ${restingHeld.book === 'shadow' ? '影子' : '模拟'}账本里，不能在这本账上挂单。`,
        }
      }
      if (req.side === 'Buy' && restingHeld?.pipeline && base.pipeline && restingHeld.pipeline !== base.pipeline) {
        return {
          ok: false,
          code: 'PIPELINE_CONFLICT',
          message: `${req.symbol} 已由管线 ${restingHeld.pipeline} 持有；加仓只能在同一管线，卖出才是允许的跨管线退出。`,
        }
      }
      // Resting sells skipped the holdings check that immediate sells do, so a
      // 150-share order against 100 held filled 100 and left 50 dead in the book.
      if (req.side === 'Sell' && restingHeld && restingHeld.quantity < lots && !req.allowShort) {
        return {
          ok: false,
          code: 'INSUFFICIENT_POSITION',
          message: `挂单卖出 ${lots} 股超过持仓 ${restingHeld.quantity} 股；allowShort=false 时不能超卖。`,
        }
      }
      if (req.side === 'Sell' && !restingHeld && !req.allowShort) {
        return {
          ok: false,
          code: 'INSUFFICIENT_POSITION',
          message: `模拟盘没有 ${req.symbol} 的持仓，卖出会变成开空；allowShort=false。`,
        }
      }
      const resting = {
        ...base,
        // Day-cumulative volume when the order joined the queue; sweep() only lets
        // it fill a share of what trades after that point.
        volumeAtPlace: dayVolume > 0 ? dayVolume : null,
        volumeDate: dayKey,
        status: 'New',
        filledQuantity: 0,
        avgFillPrice: null,
        commission: 0,
        fees: null,
        expiresAt: now.getTime() + ttl,
        reservation: req.side === 'Buy' ? reservation : 0,
      }
      this.state.orders.push(resting)
      this.save()
      const when = session.open ? `等待价格触及 ${limit}` : `已挂单，${market} 开盘后（${session.reason || '休市'}）才可能成交`
      return { ok: true, order: resting, message: `限价单已挂单（模拟盘），${when}；${Math.round(ttl / 3_600_000)} 小时后自动失效。` }
    }

    const notional = fillPrice * lots
    const fee = estimateFees({ market, side: req.side === 'Buy' ? 'BUY' : 'SELL', quantity: lots, price: fillPrice })
    const commission = fee.commission
    const cash = this.cashOf(currency)
    // Instant fills must respect cash already frozen by resting orders, or a big
    // fill eats the reservation and the resting order then starves until its TTL.
    const spendable = this.availableCash(currency)

    const held = this.state.positions[req.symbol]
    const openShort = this.state.shorts?.[req.symbol] || null
    // Covering a short is an exit, not new exposure: the 50% margin that this
    // same short froze must not be counted as unavailable when buying it back.
    const covering = req.side === 'Buy' && openShort
    const spendableForOrder = covering ? cash : spendable

    if (req.side === 'Buy' && spendableForOrder < notional + fee.total) {
      const failed = { ...base, status: 'Rejected', reason: 'INSUFFICIENT_CASH' }
      this.state.orders.push(failed)
      this.save()
      return {
        ok: false,
        code: 'INSUFFICIENT_CASH',
        message:
          `模拟盘 ${currency} 可用现金不足（已扣除未成交挂单的冻结额）：需要 ${(notional + fee.total).toFixed(2)}，` +
          `可用 ${spendableForOrder.toFixed(2)}，账面 ${cash.toFixed(2)}。`,
      }
    }

    const conflict = this._poolConflict(req.symbol, base.pool)
    if (conflict) {
      // Two pools holding one symbol would make cost basis and PnL attribution ambiguous.
      return { ok: false, code: 'POOL_CONFLICT', message: conflict }
    }

    // One direction per symbol: a buy against an open short closes it.
    if (req.side === 'Buy' && openShort) {
      // The cover belongs to the pipeline that owns the short, not to whichever
      // pipeline submitted the buy. Otherwise the short episode never closes in
      // perf: the close is booked under a different pipeline than the open.
      const closeBase = openShort.pipeline ? { ...base, pipeline: openShort.pipeline } : base
      return this._closeShort({ short: openShort, quantity: lots, price: fillPrice, fee, base: closeBase, now, currency })
    }
    if (req.side === 'Sell' && !held) {
      if (!req.allowShort) {
        const failed = { ...base, status: 'Rejected', reason: 'INSUFFICIENT_POSITION' }
        this.state.orders.push(failed)
        this.save()
        return {
          ok: false,
          code: 'INSUFFICIENT_POSITION',
          message: `模拟盘持仓不足：${req.symbol} 没有可卖仓位；做空需要先把 allowShort 打开。`,
        }
      }
      if (openShort && openShort.pipeline && openShort.pipeline !== (base.pipeline || null)) {
        return {
          ok: false,
          code: 'PIPELINE_CONFLICT',
          message: `${req.symbol} 的空头属于管线 ${openShort.pipeline}，不能由管线 ${base.pipeline} 加空；请先平空或换标的。`,
        }
      }
      return this._openShort({ quantity: lots, price: fillPrice, fee, base, now, currency, match: openShort })
    }

    const position = held || {
      symbol: req.symbol,
      currency,
      quantity: 0,
      avgCost: 0,
      realizedPnl: 0,
      pool: base.pool,
      pipeline: base.pipeline,
      book: base.book === 'shadow' ? 'shadow' : 'paper',
      openedAt: now.toISOString(),
    }
    // The ledger has two books (paper and live-mode shadow) sharing one cash pot.
    // Adding to a position across books merges two PnL streams the calibration
    // agent reads separately, so it is refused instead.
    if (held && (held.book || 'paper') !== base.book) {
      return {
        ok: false,
        code: 'BOOK_CONFLICT',
        message: `${req.symbol} 现有仓位属于 ${held.book || 'paper'} 账本，这张单是 ${base.book} 账本；两个账本不能混在同一个仓位里。`,
      }
    }
    if (!position.pool) position.pool = base.pool
    if (!position.pipeline && base.pipeline) position.pipeline = base.pipeline
    // Selling to exit is always allowed across pipelines: refusing to let a team
    // close a position another team opened would trap the risk.
    if (position.pipeline && base.pipeline && position.pipeline !== base.pipeline && req.side !== 'Sell') {
      return {
        ok: false,
        code: 'PIPELINE_CONFLICT',
        message: `${req.symbol} 已经挂在管线 ${position.pipeline} 上，不能在同一标的上跨管线下单。`,
      }
    }

    if (req.side === 'Sell' && position.quantity < lots) {
      const failed = { ...base, status: 'Rejected', reason: 'INSUFFICIENT_POSITION' }
      this.state.orders.push(failed)
      this.save()
      return {
        ok: false,
        code: 'INSUFFICIENT_POSITION',
        message: `模拟盘持仓不足：${req.symbol} 持有 ${position.quantity}，卖出 ${lots}。`,
      }
    }

    let realized = 0
    let realizedByTier = null
    let realizedByPipeline = null
    if (req.side === 'Buy') {
      const cost = position.avgCost * position.quantity + notional + fee.total
      addTierQty(position, lots, base.evidenceTier)
      addConfidence(position, lots, base.claimedConfidence, base.evidenceSnapshot)
      position.quantity += lots
      position.avgCost = position.quantity > 0 ? cost / position.quantity : 0
      this.state.cash[currency] = cash - notional - fee.total
      this.state.positions[req.symbol] = position
    } else {
      base.heldConfidence = Number.isFinite(Number(position.confidenceAvg)) ? Number(position.confidenceAvg) : null
      base.heldEvidenceSnapshot = Array.isArray(position.evidenceSnapshot) ? [...position.evidenceSnapshot] : []
      realized = (fillPrice - position.avgCost) * lots - fee.total
      realizedByTier = splitRealized(scaleTierQty(position, lots), realized)
      const owner = position.pipeline || base.pipeline
      if (owner) realizedByPipeline = { [owner]: realized }
      position.realizedPnl = (position.realizedPnl || 0) + realized
      position.quantity -= lots
      this.state.cash[currency] = cash + notional - fee.total
      this.state.realized[base.pool] = (this.state.realized[base.pool] || 0) + realized
      if (position.quantity <= 0) delete this.state.positions[req.symbol]
      else this.state.positions[req.symbol] = position
    }

    const filled = {
      ...base,
      status: 'Filled',
      filledQuantity: lots,
      avgFillPrice: fillPrice,
      commission,
      fees: fee,
      notional,
      realizedPnl: realized,
      realizedByTier,
      realizedByPipeline,
      filledAt: now.toISOString(),
    }
    this.state.orders.push(filled)
    this.save()
    return {
      ok: true,
      order: filled,
      message:
        `模拟成交：${req.side === 'Buy' ? '买入' : '卖出'} ${req.symbol} ${lots} @ ${fillPrice.toFixed(3)}，` +
        `费用合计 ${fee.total.toFixed(2)} ${currency}（佣金 ${fee.commission.toFixed(2)}）。`,
    }
  }

  /** Cash that is not already committed to resting buy orders or short collateral. */
  availableCash(currency) {
    let reserved = this.shortMarginOf(currency)
    for (const order of this.openOrders()) {
      if (order.side !== 'Buy' || (order.currency || 'HKD') !== currency) continue
      const amount = Number(order.reservation)
      reserved += Number.isFinite(amount) && amount > 0 ? amount : (Number(order.limitPrice) || 0) * (Number(order.quantity) || 0)
    }
    return this.cashOf(currency) - reserved
  }

  /** Collateral held against open shorts in one currency. */
  shortMarginOf(currency) {
    let total = 0
    for (const short of this.shortPositions()) {
      if ((short.currency || currencyOf(short.symbol)) !== currency) continue
      total += Number(short.margin) || 0
    }
    return total
  }

  reservedCash(currency) {
    return this.cashOf(currency) - this.availableCash(currency)
  }

  /** Open short positions, as a list (mirrors positions()). */
  shortPositions() {
    return Object.values(this.state.shorts || {}).filter((s) => s.quantity > 0)
  }

  _openShort({ quantity, price, fee, base, now, currency, match }) {
    const notional = price * quantity
    const margin = notional * SHORT_MARGIN_RATIO
    if (this.availableCash(currency) < margin + fee.total) {
      return {
        ok: false,
        code: 'INSUFFICIENT_MARGIN',
        message: `开空需要保证金 ${margin.toFixed(2)} ${currency}（名义的 ${SHORT_MARGIN_RATIO * 100}%），可用 ${this.availableCash(currency).toFixed(2)}。`,
      }
    }
    const short = match || {
      symbol: base.symbol,
      currency,
      quantity: 0,
      avgPrice: 0,
      pool: base.pool,
      pipeline: base.pipeline,
      book: base.book,
      openedAt: now.toISOString(),
      margin: 0,
    }
    if (short.pool !== base.pool) {
      return { ok: false, code: 'POOL_CONFLICT', message: `${base.symbol} 的空头属于 ${short.pool} 池，不能跨池加空。` }
    }
    if ((short.book || 'paper') !== base.book) {
      return { ok: false, code: 'BOOK_CONFLICT', message: `${base.symbol} 的空头在另一本账上，不能合并加空。` }
    }
    if (base.pipeline && short.pipeline && base.pipeline !== short.pipeline) {
      return {
        ok: false,
        code: 'PIPELINE_CONFLICT',
        message: `${base.symbol} 的空头已由管线 ${short.pipeline} 持有，不能跨管线加空（卖出平仓才是允许的退出）。`,
      }
    }
    const totalCost = short.avgPrice * short.quantity + price * quantity
    short.quantity += quantity
    short.avgPrice = totalCost / short.quantity
    short.margin = (short.margin || 0) + margin
    // Fees are part of the short's cost basis, not of the "free" proceeds.
    short.feesPaid = (short.feesPaid || 0) + fee.total
    short.book = short.book || base.book
    this.state.shorts[base.symbol] = short
    this.state.cash[currency] = this.cashOf(currency) + notional - fee.total
    const filled = {
      ...base,
      status: 'Filled',
      filledQuantity: quantity,
      avgFillPrice: price,
      commission: fee.commission,
      fees: fee,
      notional,
      effect: 'OpenShort',
      realizedPnl: 0,
      filledAt: now.toISOString(),
    }
    this.state.orders.push(filled)
    this.save()
    return {
      ok: true,
      order: filled,
      message: `模拟开空：卖出 ${base.symbol} ${quantity} @ ${price.toFixed(3)}，占用保证金 ${margin.toFixed(2)} ${currency}。`,
    }
  }

  _closeShort({ short, quantity, price, fee, base, now, currency }) {
    if (quantity > short.quantity) {
      return {
        ok: false,
        code: 'INSUFFICIENT_POSITION',
        message: `空头只有 ${short.quantity} 股，买回 ${quantity} 股超出了。`,
      }
    }
    const notional = price * quantity
    const marginReleased = (short.margin || 0) * (quantity / short.quantity)
    // Opening fees belong to the trade: charging only the buy-back fee made every
    // short look ~2x cheaper than the equivalent long round trip.
    const openFeeShare = (short.feesPaid || 0) * (quantity / short.quantity)
    const realized = (short.avgPrice - price) * quantity - fee.total - openFeeShare
    short.quantity -= quantity
    short.margin = Math.max(0, (short.margin || 0) - marginReleased)
    short.feesPaid = Math.max(0, (short.feesPaid || 0) - openFeeShare)
    // The sale proceeds were credited when the short opened, and the collateral is
    // parked (availableCash deducts it), never deducted from cash. Closing therefore
    // only pays the buy-back plus fees — the old `+ marginReleased` credited the
    // collateral a second time and shorting the same stock back and forth printed cash.
    this.state.cash[currency] = this.cashOf(currency) - notional - fee.total
    const pool = short.pool || base.pool
    this.state.realized[pool] = (this.state.realized[pool] || 0) + realized
    // Attribution is per pipeline, not per pool. Booking the pool id here made
    // every short cover invisible to the pipeline that actually owned it.
    const owner = short.pipeline || base.pipeline
    if (short.quantity <= 0) delete this.state.shorts[base.symbol]
    else this.state.shorts[base.symbol] = short
    const filled = {
      ...base,
      status: 'Filled',
      filledQuantity: quantity,
      avgFillPrice: price,
      commission: fee.commission,
      fees: fee,
      notional,
      effect: 'CloseShort',
      realizedPnl: realized,
      realizedByPipeline: owner ? { [owner]: realized } : null,
      filledAt: now.toISOString(),
    }
    this.state.orders.push(filled)
    this.save()
    return {
      ok: true,
      order: filled,
      message: `模拟平空：买回 ${base.symbol} ${quantity} @ ${price.toFixed(3)}，实现盈亏 ${realized.toFixed(2)} ${currency}。`,
    }
  }

  cancel(orderId) {
    const order = this.state.orders.find((o) => o.id === orderId)
    if (!order) return { ok: false, code: 'NOT_FOUND', message: `模拟盘没有订单 ${orderId}。` }
    if (order.status !== 'New') {
      return { ok: false, code: 'NOT_CANCELLABLE', message: `订单 ${orderId} 当前状态是 ${order.status}，不能撤单。` }
    }
    order.status = 'Cancelled'
    order.cancelledAt = new Date().toISOString()
    this.save()
    return { ok: true, order, message: `已撤销模拟盘订单 ${orderId}。` }
  }

  /**
   * Re-evaluate resting limit orders against fresh quotes.
   *
   * Three things it now refuses to do: fill outside a trading session (a weekend
   * quote refresh used to fill Thursday's order), fill an order past its TTL, and
   * fill without charging fees or respecting the cash the order reserved.
   */
  sweep(
    quotesBySymbol,
    {
      now = Date.now(),
      sessions = null,
      holidays = null,
      slippageBps = 5,
      maxQuoteAgeMs = 15 * 60_000,
      participationRate = DEFAULT_PARTICIPATION_RATE,
      fillOnTouch = false,
    } = {},
  ) {
    const touched = []
    const stamp = new Date(now)
    for (const order of this.openOrders()) {
      if (Number(order.expiresAt) > 0 && now >= Number(order.expiresAt)) {
        order.status = 'Expired'
        order.expiredAt = stamp.toISOString()
        touched.push(order)
        continue
      }
      const quote = quotesBySymbol?.[order.symbol]
      const rawLast = Number(quote?.lastDone)
      const last = Number.isFinite(rawLast) && rawLast > 0 ? rawLast : null
      if (last === null) continue
      // A stale quote must not fill a resting order: after a feed outage the last
      // known price can be hours old, and a Friday close is not a Monday fill.
      const quoteAt = Number(quote?.timestamp ?? (quote?.quotedAt ? Date.parse(quote.quotedAt) : NaN))
      if (Number.isFinite(quoteAt) && now - quoteAt > maxQuoteAgeMs) continue
      const limit = Number(order.limitPrice)
      if (!Number.isFinite(limit) || limit <= 0) continue
      const currency = order.currency || 'HKD'
      const market = marketOfCurrency(currency)
      // A legacy ledger may hold an order from a market this build has no fees
      // for; leaving it resting is honest, throwing here would poison the sweep.
      if (!market || !marketKey(market)) continue
      const session = sessions?.[market] || sessionState(market, now, { holidays })
      if (!session.open) continue
      // Queue position: a touch is not a fill (see fill-model.js). An exact print
      // at the limit means the shares ahead of you traded, not that you did.
      if (!crossesQueue({ side: order.side, last, limit, fillOnTouch })) continue
      const slipped = roundToTick(market, applySlippage(last, { side: order.side, bps: slippageBps }))
      const fillPrice = order.side === 'Buy' ? Math.min(limit, slipped) : Math.max(limit, slipped)
      const pool = normalizePool(order.pool)
      const requested = Number(order.quantity)
      const prevFilled = Number(order.filledQuantity) || 0
      // Volume allowance for this session: cumulative volume after the order
      // joined, times the participation rate, minus what this order already took.
      const dayKey = volumeDayKey(now)
      const baseInfo = volumeBaseline({ order, volume: quote?.volume, dayKey, previousDayKey: order.volumeDate })
      if (baseInfo.reset) {
        order.volumeDate = dayKey
        order.volumeAtPlace = 0
        // Fills from the previous session must not consume today's volume
        // allowance: the baseline reset only zeroed the traded-volume anchor while
        // filledQuantity stayed all-time, so the order got no room on day two.
        order.volumeFilled = 0
      }
      const filledThisSession = Number.isFinite(Number(order.volumeFilled))
        ? Number(order.volumeFilled)
        : baseInfo.reset
          ? 0
          : prevFilled
      const room = volumeRoom({
        quantity: requested,
        filledQuantity: filledThisSession,
        volume: quote?.volume,
        baseline: baseInfo.baseline,
        participationRate,
      })
      if (room.known && room.room <= 0) continue
      const volumeCap = room.known ? room.room : requested
      const openShort = this.state.shorts?.[order.symbol]
      // A resting buy against an open short is a cover, not a new long. Filling it
      // as a long produced a simultaneous long+short in the same symbol and left
      // the short's margin locked.
      if (order.side === 'Buy' && openShort && (openShort.book || 'paper') === (order.book || 'paper')) {
        const coverQty = Math.min(requested, volumeCap, Number(openShort.quantity) || 0)
        if (coverQty <= 0) continue
        const coverNotional = fillPrice * coverQty
        const coverFee = estimateFees({ market, side: 'BUY', quantity: coverQty, price: fillPrice })
        const coverCash = this.cashOf(currency)
        if (coverCash < coverNotional + coverFee.total) continue
        const openFee = Number(openShort.feesPaid) || 0
        const openFeeShare = openShort.quantity > 0 ? openFee * (coverQty / openShort.quantity) : 0
        const coverRealized = (openShort.avgPrice - fillPrice) * coverQty - coverFee.total - openFeeShare
        // Release the margin locked for the covered slice. Without this a partial
        // cover leaves `availableCash` subtracting the old full-size margin forever.
        const marginShare =
          openShort.quantity > 0 ? (Number(openShort.margin) || 0) * (coverQty / openShort.quantity) : 0
        openShort.quantity -= coverQty
        if (openShort.quantity <= 0) delete this.state.shorts[order.symbol]
        else {
          openShort.feesPaid = Math.max(0, openFee - openFeeShare)
          openShort.margin = Math.max(0, (Number(openShort.margin) || 0) - marginShare)
          this.state.shorts[order.symbol] = openShort
        }
        this.state.cash[currency] = coverCash - coverNotional - coverFee.total
        this.state.realized[normalizePool(openShort.pool)] =
          (this.state.realized[normalizePool(openShort.pool)] || 0) + coverRealized
        order.realizedPnl = (Number(order.realizedPnl) || 0) + coverRealized
        const submitter = order.pipeline
        const owner = openShort.pipeline || order.pipeline
        if (owner) {
          // Key the fill under the short's pipeline so perf can close that episode.
          order.pipeline = owner
          order.realizedByPipeline = { ...(order.realizedByPipeline || {}), [owner]: (order.realizedByPipeline?.[owner] || 0) + coverRealized }
        }
        // The resting order was placed as a plain Buy; only this fill knows it is a
        // cover. Without the effect, perf books the cover as a new long episode.
        order.effect = 'CloseShort'
        this._recordFill(order, {
          realized: coverRealized, owner, submitter,
          quantity: coverQty,
          fillPrice,
          notional: coverNotional,
          fee: coverFee,
          remaining: requested - coverQty,
          prevFilled,
          stamp,
          market,
        })
        if (order.status !== 'Filled') order.partialAt = stamp.toISOString()
        touched.push(order)
        continue
      }
      const held = this.state.positions[order.symbol]
      if (held && held.quantity > 0 && (held.pool || 'unassigned') !== pool) continue
      if (held && (held.book || 'paper') !== (order.book || 'paper')) continue
      const position = held || {
        symbol: order.symbol,
        currency,
        quantity: 0,
        avgCost: 0,
        realizedPnl: 0,
        pool,
        pipeline: order.pipeline || null,
        book: order.book === 'shadow' ? 'shadow' : 'paper',
        openedAt: stamp.toISOString(),
      }
      if (!position.pool) position.pool = pool
      if (!position.pipeline && order.pipeline) position.pipeline = order.pipeline
      if (position.pipeline && order.pipeline && position.pipeline !== order.pipeline && order.side !== 'Sell') continue

      // Partial fills: a resting order fills what the cash (buy) or the holding
      // (sell) can actually cover and leaves the remainder working, instead of
      // all-or-nothing filling that starved behind another reservation.
      const unitFee = estimateFees({ market, side: order.side === 'Buy' ? 'BUY' : 'SELL', quantity: 1, price: fillPrice }).total
      let quantity = Math.min(requested, volumeCap)
      if (order.side === 'Buy') {
        // availableCash() already subtracts this order's own reservation; adding
        // it back is the difference between "fills in slices" and "never fills".
        const buyingPower = this.availableCash(currency) + (Number(order.reservation) || 0)
        const affordable = Math.floor(buyingPower / (fillPrice + unitFee))
        if (affordable <= 0) continue
        quantity = Math.min(quantity, affordable)
      } else {
        if (position.quantity <= 0) continue
        quantity = Math.min(quantity, position.quantity)
      }
      const notional = fillPrice * quantity
      const fee = estimateFees({ market, side: order.side === 'Buy' ? 'BUY' : 'SELL', quantity, price: fillPrice })
      let realized = 0
      if (order.side === 'Buy') {
        const cost = position.avgCost * position.quantity + notional + fee.total
        addTierQty(position, quantity, order.evidenceTier)
        addConfidence(position, quantity, order.claimedConfidence, order.evidenceSnapshot)
        position.quantity += quantity
        position.avgCost = cost / position.quantity
        this.state.positions[order.symbol] = position
        this.state.cash[currency] = this.state.cash[currency] - notional - fee.total
      } else {
        order.heldConfidence = Number.isFinite(Number(position.confidenceAvg)) ? Number(position.confidenceAvg) : null
        order.heldEvidenceSnapshot = Array.isArray(position.evidenceSnapshot) ? [...position.evidenceSnapshot] : []
        realized = (fillPrice - position.avgCost) * quantity - fee.total
        position.realizedPnl = (position.realizedPnl || 0) + realized
        position.quantity -= quantity
        // A partially filled sell can execute in several slices; overwriting this
        // lost every realized slice except the last one.
        order.realizedPnl = (Number(order.realizedPnl) || 0) + realized
        const sliceTiers = splitRealized(scaleTierQty(position, quantity), realized)
        order.realizedByTier = mergeRealized(order.realizedByTier, sliceTiers)
        if (position.pipeline || order.pipeline) {
          const owner = position.pipeline || order.pipeline
          order.realizedByPipeline = {
            ...(order.realizedByPipeline || {}),
            [owner]: (order.realizedByPipeline?.[owner] || 0) + realized,
          }
        }
        this.state.realized[pool] = (this.state.realized[pool] || 0) + realized
        if (position.quantity <= 0) delete this.state.positions[order.symbol]
        else this.state.positions[order.symbol] = position
        this.state.cash[currency] = this.state.cash[currency] + notional - fee.total
      }
      const remaining = requested - quantity
      // If this order previously filled as a short cover, a later slice that opens
      // a long must not inherit CloseShort; perf would lose the new position.
      order.effect = order.side === 'Buy' ? 'Buy' : 'Sell'
      this._recordFill(order, { quantity, fillPrice, notional, fee, remaining, prevFilled, stamp, market,
        realized, owner:order.side === 'Sell' ? position.pipeline || order.pipeline : null, submitter:order.pipeline })
      if (remaining > 0) order.partialAt = stamp.toISOString()
      touched.push(order)
    }
    if (touched.length) this.save()
    return touched
  }

  /** Apply one fill slice to a resting order and leave the remainder working. */
  _recordFill(order, slice) {
    const { quantity, fillPrice, notional, fee, remaining, prevFilled, stamp, market } = slice
    appendFillDay(order, slice)
    order.filledQuantity = prevFilled + quantity
    // Volume participation is tracked per session, separately from the all-time
    // filled quantity, so a new day starts with the full slice.
    const sessionFilled = Number.isFinite(Number(order.volumeFilled)) ? Number(order.volumeFilled) : prevFilled
    order.volumeFilled = sessionFilled + quantity
    order.commission = (Number(order.commission) || 0) + fee.commission
    order.feesTotal = (Number(order.feesTotal) || 0) + fee.total
    order.fees = fee
    // Weighted average, not the last slice's price.
    const priorAvg = Number(order.avgFillPrice)
    order.avgFillPrice =
      prevFilled > 0 && Number.isFinite(priorAvg)
        ? (priorAvg * prevFilled + fillPrice * quantity) / (prevFilled + quantity)
        : fillPrice
    order.filledNotional = (Number(order.filledNotional) || 0) + notional
    if (remaining > 0) {
      // Keep the unfilled remainder's own reservation in sync, otherwise the next
      // sweep sizes against cash that is still frozen for the already-filled part.
      const restPrice = Number(order.limitPrice) || fillPrice
      order.quantity = remaining
      order.notional = remaining * restPrice
      order.reservation =
        order.side === 'Buy'
          ? remaining * restPrice + estimateFees({ market, side: 'BUY', quantity: remaining, price: restPrice }).total
          : 0
    } else {
      order.status = 'Filled'
      order.notional = Number(order.filledNotional) || notional
      order.reservation = 0
      order.filledAt = stamp.toISOString()
    }
  }

  /**
   * Persist the latest marks so pipeline exposure and guard scans do not value a
   * position at cost. Explicit, because a "read" that writes to the ledger is a
   * lie the next caller trusts.
   */
  mark(quotesBySymbol) {
    let changed = 0
    for (const position of this.positions()) {
      const rawLast = Number(quotesBySymbol?.[position.symbol]?.lastDone)
      if (!Number.isFinite(rawLast) || rawLast <= 0) continue
      if (position.lastPrice === rawLast) continue
      position.lastPrice = rawLast
      position.markedAt = new Date().toISOString()
      changed += 1
    }
    for (const short of this.shortPositions()) {
      const rawLast = Number(quotesBySymbol?.[short.symbol]?.lastDone)
      if (!Number.isFinite(rawLast) || rawLast <= 0) continue
      if (short.lastPrice === rawLast) continue
      short.lastPrice = rawLast
      short.markedAt = new Date().toISOString()
      changed += 1
    }
    if (changed) this.safeSave()
    return changed
  }

  /** Mark-to-market snapshot. Pure: it never mutates the ledger. */
  snapshot(quotesBySymbol) {
    const rows = this.positions().map((p) => {
      const rawLast = Number(quotesBySymbol?.[p.symbol]?.lastDone)
      const last = Number.isFinite(rawLast) && rawLast > 0 ? rawLast : Number(p.lastPrice) > 0 ? Number(p.lastPrice) : null
      const marketPrice = last === null ? p.avgCost : last
      const value = marketPrice * p.quantity
      const cost = p.avgCost * p.quantity
      return {
        ...p,
        lastPrice: last,
        marketValue: value,
        unrealizedPnl: value - cost,
        unrealizedPct: cost > 0 ? (value - cost) / cost : 0,
      }
    })
    const shortRows = this.shortPositions().map((s) => {
      const rawLast = Number(quotesBySymbol?.[s.symbol]?.lastDone)
      const last = Number.isFinite(rawLast) && rawLast > 0 ? rawLast : Number(s.lastPrice) > 0 ? Number(s.lastPrice) : null
      const marketPrice = last === null ? s.avgPrice : last
      // A short profits when the price falls: (entry - mark) * quantity.
      const unrealized = (s.avgPrice - marketPrice) * s.quantity
      return {
        ...s,
        side: 'short',
        lastPrice: last,
        marketValue: -marketPrice * s.quantity,
        unrealizedPnl: unrealized,
        unrealizedPct: s.avgPrice > 0 ? (s.avgPrice - marketPrice) / s.avgPrice : 0,
      }
    })
    const byCurrency = {}
    for (const row of [...rows, ...shortRows]) {
      const bucket = (byCurrency[row.currency] ||= { marketValue: 0, cost: 0, unrealizedPnl: 0 })
      bucket.marketValue += row.marketValue
      bucket.cost += row.avgCost !== undefined ? row.avgCost * row.quantity : row.avgPrice * row.quantity
      bucket.unrealizedPnl += row.unrealizedPnl
    }
    return { rows, shorts: shortRows, byCurrency }
  }

  /**
   * Apply a split (ratio > 1) or reverse split (ratio < 1) to one symbol.
   * Without this, a 1:2 split looked like a -50% day and tripped the stop-loss,
   * which then sold the position at market.
   */
  applySplit(symbol, { ratio, now = new Date() } = {}) {
    const factor = Number(ratio)
    if (!(factor > 0)) return { ok: false, code: 'BAD_RATIO', message: 'ratio 必须是正数（2 表示 1 拆 2，0.5 表示 2 合 1）。' }
    const position = this.state.positions[symbol]
    const short = this.state.shorts?.[symbol]
    const open = this.openOrders(symbol)
    // A split with no position but a resting order is still a real action: the
    // order must be rescaled or it fills at the post-split price.
    if (!position && !short && open.length === 0) {
      return { ok: false, code: 'NO_POSITION', message: `${symbol} 没有持仓、空头或挂单，无需处理公司行动。` }
    }
    if (position) {
      position.quantity = Math.round(position.quantity * factor * 1e6) / 1e6
      position.avgCost = position.avgCost / factor
      if (Number.isFinite(Number(position.lastPrice))) position.lastPrice = Number(position.lastPrice) / factor
      if (position.tierQty) for (const tier of Object.keys(position.tierQty)) position.tierQty[tier] *= factor
      position.adjustedAt = now.toISOString()
    }
    if (short) {
      short.quantity = Math.round(short.quantity * factor * 1e6) / 1e6
      short.avgPrice = short.avgPrice / factor
      if (Number.isFinite(Number(short.lastPrice))) short.lastPrice = Number(short.lastPrice) / factor
      short.adjustedAt = now.toISOString()
    }
    // Resting orders must be rescaled too: a 1:2 split left a buy at 400 for 100
    // shares untouched, and the very next tick filled it at 250 (a 37% discount).
    let rescaled = 0
    for (const order of open) {
      const qty = Number(order.quantity)
      const limit = Number(order.limitPrice)
      if (!(qty > 0) || !(limit > 0)) continue
      order.quantity = Math.round(qty * factor * 1e6) / 1e6
      order.limitPrice = roundToTick(marketOfCurrency(order.currency || currencyOf(symbol)), limit / factor)
      order.notional = order.quantity * order.limitPrice
      // A partially filled order keeps its fill history: scale the share count
      // and per-share price so the filled notional (money) stays unchanged.
      if (Number(order.filledQuantity) > 0) {
        order.filledQuantity = Math.round(Number(order.filledQuantity) * factor * 1e6) / 1e6
        rescaleFillDays(order, factor)
        if (Number.isFinite(Number(order.avgFillPrice))) order.avgFillPrice = Number(order.avgFillPrice) / factor
      }
      if (order.side === 'Buy') {
        order.reservation =
          order.notional +
          estimateFees({ market: marketOfCurrency(order.currency || currencyOf(symbol)), side: 'BUY', quantity: order.quantity, price: order.limitPrice }).total
      }
      order.adjustedAt = now.toISOString()
      rescaled += 1
    }
    const record = { symbol, kind: 'split', ratio: factor, at: now.toISOString(), ordersRescaled: rescaled }
    this.state.adjustments.push(record)
    this.save()
    return {
      ok: true,
      adjustment: record,
      message: `${symbol} 已按 ${factor}:1 调整持仓、空头与 ${rescaled} 张挂单（不产生盈亏）。`,
    }
  }

  /** Cash dividend: credited to the position's currency and to realized PnL. */
  applyDividend(symbol, { perShare, now = new Date(), taxRate = null } = {}) {
    const amount = Number(perShare)
    if (!(amount > 0)) return { ok: false, code: 'BAD_AMOUNT', message: 'perShare 必须是正数（每股税前金额）。' }
    const position = this.state.positions[symbol]
    const short = this.state.shorts?.[symbol]
    if (!position && !short) return { ok: false, code: 'NO_POSITION', message: `${symbol} 没有持仓或空头，不派息。` }
    // Withholding differs by market (HK 0, US 30% for non-residents, CN 10-20%).
    // A flat 10% was wrong in both directions and hid the US case entirely.
    const market = marketOfCurrency(currencyOf(symbol))
    // `Number(null) === 0`, so the documented default (market rate) never ran and
    // every dividend went out untaxed unless the caller passed a non-number.
    const explicit = taxRate !== null && taxRate !== undefined && taxRate !== ''
    const rate = explicit && Number.isFinite(Number(taxRate))
      ? Math.min(0.5, Math.max(0, Number(taxRate)))
      : market === 'US'
        ? 0.3
        : market === 'CN'
          ? 0.1
          : 0
    const records = []
    if (position) {
      const currency = position.currency || currencyOf(symbol)
      const gross = amount * position.quantity
      const net = Math.round(gross * (1 - rate) * 100) / 100
      this.state.cash[currency] = (this.state.cash[currency] || 0) + net
      this.state.realized[position.pool || 'unassigned'] = (this.state.realized[position.pool || 'unassigned'] || 0) + net
      position.dividends = (position.dividends || 0) + net
      records.push({
        side: 'long',
        gross,
        net,
        pool: position.pool || 'unassigned',
        pipeline: position.pipeline || null,
        currency,
      })
    }
    if (short) {
      // A short pays the dividend: the borrower owes it to the lender, with no
      // withholding credit. Ignoring it made shorting high-yield names free.
      const currency = short.currency || currencyOf(symbol)
      const gross = amount * short.quantity
      this.state.cash[currency] = (this.state.cash[currency] || 0) - gross
      this.state.realized[short.pool || 'unassigned'] = (this.state.realized[short.pool || 'unassigned'] || 0) - gross
      records.push({
        side: 'short',
        gross,
        net: -gross,
        pool: short.pool || 'unassigned',
        pipeline: short.pipeline || null,
        currency,
      })
    }
    const record = { symbol, kind: 'dividend', perShare: amount, taxRate: rate, records, at: now.toISOString() }
    this.state.adjustments.push(record)
    this.save()
    const parts = records.map((r) =>
      r.side === 'long'
        ? `多头税后入账 ${r.net.toFixed(2)} ${currencyOf(symbol)}（预扣 ${(rate * 100).toFixed(0)}%）`
        : `空头付出 ${r.gross.toFixed(2)} ${currencyOf(symbol)}`,
    )
    return { ok: true, adjustment: record, message: `${symbol} 派息 ${amount}/股：${parts.join('；')}。` }
  }
}
