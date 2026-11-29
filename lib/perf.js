// Performance readout for the strategy allocator: what each pool actually did.
// Derived only from the paper ledger, so it is a record of simulated fills, not a
// claim about real trading. No FX conversion: every amount stays in its currency.
import { POOL_IDS } from './pools.js'

function blank() {
  return {
    fills: 0,
    buys: 0,
    sells: 0,
    closes: 0,
    wins: 0,
    losses: 0,
    winRate: null,
    realized: 0,
    // `commission` is the whole fee bill now (commission + taxes + levies) because
    // that is what actually left the account; `commissionOnly` keeps the broker
    // commission alone for anyone who needs the old number.
    commission: 0,
    fees: 0,
    commissionOnly: 0,
    taxes: 0,
    volume: 0,
    openPositions: 0,
    openCost: 0,
    openValue: 0,
    // Open shorts are not "minus a position": their P/L is (avg - mark) * qty,
    // which the long formula openValue - openCost would invert.
    shortUnrealized: 0,
    unrealized: 0,
    realizedToday: 0,
    lastFillAt: null,
  }
}

function todayKey(now) {
  return new Date(now).toDateString()
}

/** Total cost of a fill: feesTotal accumulates every partial fill, fees.total is
 * the latest estimate, commission is the old fee-less record. */
function feesOf(order) {
  const total = Number(order.feesTotal)
  if (Number.isFinite(total) && total > 0) return total
  const single = Number(order.fees?.total)
  if (Number.isFinite(single) && single > 0) return single
  return Number(order.commission) || 0
}

/**
 * @param {object} paperState ledger state
 * @param {{days?: number, priceMap?: object, now?: number}} opts
 */
export function performanceOf(paperState, { days = 30, priceMap = {}, now = Date.now() } = {}) {
  const pools = {}
  for (const id of [...POOL_IDS, 'unassigned']) pools[id] = blank()
  const byDay = new Map()
  const byRole = {}
  const byTier = {}
  const byPipeline = {}
  const byBook = {}
  // Every pool mixes currencies as soon as the account trades more than one market,
  // and HKD + USD is not a number. The per-currency buckets are the honest readout;
  // `totals` stays for compatibility and says when it is mixing.
  const byCurrency = {}
  const today = todayKey(now)
  const since = now - days * 86_400_000

  const roleBucket = (role) => (byRole[role] ||= { fills: 0, buys: 0, sells: 0, wins: 0, losses: 0, winRate: null, realized: 0 })
  const tierBucket = (tier) => (byTier[tier] ||= { closes: 0, wins: 0, losses: 0, winRate: null, realized: 0 })
  const bookBucket = () =>
    (byBook.paper ||= { fills: 0, buys: 0, sells: 0, closes: 0, wins: 0, losses: 0, winRate: null, realized: 0, commission: 0, commissionOnly: 0 })
  const shadowBucket = () =>
    (byBook.shadow ||= { fills: 0, buys: 0, sells: 0, closes: 0, wins: 0, losses: 0, winRate: null, realized: 0, commission: 0, commissionOnly: 0 })
  const pipelineBucket = (id) =>
    (byPipeline[id] ||= { fills: 0, buys: 0, sells: 0, closes: 0, wins: 0, losses: 0, winRate: null, realized: 0, commission: 0, commissionOnly: 0 })

  // One position can be sold in several fills (scale-outs, partial fills over ticks).
  // Those are one decision, not three, so wins/losses are counted when the episode
  // closes, not per Sell row. The ledger has no position id, so an episode is
  // (book, symbol, pool, pipeline, currency): a buy opens it, a buy while it is
  // already flat opens the next one, and sells catch up with the bought quantity.
  const episodes = new Map()
  const episodeOf = (order, dir = 'long') => {
    const key = [
      dir,
      order.book === 'shadow' ? 'shadow' : 'paper',
      order.symbol || '',
      order.pool || '',
      order.pipeline || '',
      order.currency || '',
    ].join('|')
    let ep = episodes.get(key)
    if (!ep || ep.closed) {
      ep = { bought: 0, sold: 0, covered: 0, realized: 0, pipeline: {}, tier: {}, closed: false }
      episodes.set(key, ep)
    }
    return { key, ep }
  }

  for (const order of paperState.orders || []) {
    // A partially filled order that later expired still produced real fills and
    // real fees; only orders with zero fill contribute nothing.
    if (order.status !== 'Filled' && !(Number(order.filledQuantity) > 0)) continue
    const id = POOL_IDS.includes(order.pool) ? order.pool : 'unassigned'
    const p = pools[id]
    const filledAt = new Date(order.filledAt || order.createdAt || now)
    if (filledAt.getTime() < since) continue

    const currency = String(order.currency || 'HKD').toUpperCase()
    const c = (byCurrency[currency] ||= blank())
    const quantity = Number(order.filledQuantity || order.quantity || 0)
    const notional = Number(order.avgFillPrice) * quantity
    const volume = Number.isFinite(notional) ? notional : 0
    const fees = feesOf(order)
    const commission = Number(order.commission) || 0
    for (const bucket of [p, c]) {
      bucket.fills += 1
      bucket.volume += volume
      bucket.fees += fees
      bucket.commissionOnly += commission
      bucket.commission = bucket.fees
      bucket.taxes += Math.max(0, fees - commission)
      if (!bucket.lastFillAt || filledAt.getTime() > new Date(bucket.lastFillAt).getTime()) {
        bucket.lastFillAt = filledAt.toISOString()
      }
    }
    const role = order.role || id
    const r = roleBucket(role)
    r.fills += 1
    // Real (paper) fills vs live-mode shadow fills: the point of the split is
    // that a shadow trade must never be presented as a live result.
    const book = order.book === 'shadow' ? shadowBucket() : bookBucket()
    book.fills += 1
    book.commissionOnly += commission
    book.commission += fees
    const pipe = order.pipeline ? pipelineBucket(order.pipeline) : null
    if (pipe) {
      pipe.fills += 1
      pipe.commissionOnly += commission
      pipe.commission += fees
    }
    // Legs of a short are the mirror image of a long: opening a short is a Sell
    // that is not a close, covering it is a Buy that is. Keying everything on side
    // made the open look like a loss and the cover disappear entirely.
    const effect = order.effect || null
    const shortOpen = effect === 'OpenShort'
    const shortClose = effect === 'CloseShort'
    const addsToLong = order.side === 'Buy' && !shortClose
    const closesLong = order.side === 'Sell' && !shortOpen
    const closes = shortClose || closesLong
    const dir = shortOpen || shortClose ? 'short' : 'long'
    const { key: episodeKey, ep } = episodeOf(order, dir)
    let episodeClosed = false
    // A buy that covers a short is still a buy trade; only the episode balance
    // treats it as a close. Keying the trade counters on `addsToLong` reported a
    // cover as a sell, inflating both buy and sell counts.
    if (order.side === 'Buy') {
      if (addsToLong) ep.bought += quantity
      p.buys += 1
      c.buys += 1
      r.buys += 1
      book.buys += 1
      if (pipe) pipe.buys += 1
    } else {
      p.sells += 1
      c.sells += 1
      r.sells += 1
      book.sells += 1
      if (pipe) pipe.sells += 1
    }
    if (shortOpen) {
      ep.sold += quantity
    }
    if (closes) {
      const realized = Number(order.realizedPnl) || 0
      p.realized += realized
      c.realized += realized
      r.realized += realized
      book.realized += realized
      if (filledAt.toDateString() === today) {
        p.realizedToday += realized
        // The dividend branch already credited the currency bucket; the fill
        // branch did not, so "today" totals disagreed between the two views.
        c.realizedToday += realized
      }
      if (shortClose) ep.covered += quantity
      else ep.sold += quantity
      ep.realized += realized
      episodeClosed = shortClose
        ? ep.sold > 0 && ep.covered >= ep.sold - 1e-9
        : ep.bought > 0 && ep.sold >= ep.bought - 1e-9

      // And by the pipeline that owned the position. The money is attributed per
      // fill (that is how the ledger splits it) but the win/loss sample is recorded
      // once, when the position closes.
      if (pipe || Object.keys(order.realizedByPipeline || {}).length) {
        const owner = order.realizedByPipeline && typeof order.realizedByPipeline === 'object'
          ? order.realizedByPipeline
          : { [order.pipeline]: realized }
        let credited = 0
        for (const [pipelineId, part] of Object.entries(owner)) {
          const amount = Number(part) || 0
          pipelineBucket(pipelineId).realized += amount
          credited += 1
          ep.pipeline[pipelineId] = (ep.pipeline[pipelineId] || 0) + amount
        }
        // Only fall back when the split credited nothing at all. A split that sums
        // to zero already credited its parts, and adding the order P/L on top of it
        // counted the same close twice.
        if (!credited && order.pipeline) {
          pipe.realized += realized
          ep.pipeline[order.pipeline] = (ep.pipeline[order.pipeline] || 0) + realized
        }
      }

      // Split by the evidence tiers that funded the position being sold.
      const split = order.realizedByTier && typeof order.realizedByTier === 'object'
        ? order.realizedByTier
        : { [order.evidenceTier || 'none']: realized }
      for (const [tier, part] of Object.entries(split)) {
        const amount = Number(part) || 0
        tierBucket(tier).realized += amount
        ep.tier[tier] = (ep.tier[tier] || 0) + amount
      }
    }

    if (episodeClosed) {
      ep.closed = true
      for (const bucket of [p, c]) {
        bucket.closes += 1
        if (ep.realized > 0) bucket.wins += 1
        else if (ep.realized < 0) bucket.losses += 1
      }
      book.closes += 1
      if (ep.realized > 0) book.wins += 1
      else if (ep.realized < 0) book.losses += 1
      r.wins += ep.realized > 0 ? 1 : 0
      r.losses += ep.realized < 0 ? 1 : 0
      for (const [pipelineId, amount] of Object.entries(ep.pipeline)) {
        const bucket = pipelineBucket(pipelineId)
        bucket.closes += 1
        if (amount > 0) bucket.wins += 1
        else if (amount < 0) bucket.losses += 1
      }
      for (const [tier, amount] of Object.entries(ep.tier)) {
        const bucket = tierBucket(tier)
        bucket.closes += 1
        if (amount > 0) bucket.wins += 1
        else if (amount < 0) bucket.losses += 1
      }
      episodes.delete(episodeKey)
    }

    const key = filledAt.toDateString()
    const row = byDay.get(key) || { date: key, fills: 0, realized: 0, short: 0, long: 0 }
    row.fills += 1
    if (closes) {
      const realized = Number(order.realizedPnl) || 0
      row.realized += realized
      if (id === 'short' || id === 'long') row[id] += realized
    }
    byDay.set(key, row)
  }

  // Cash dividends are realized P/L that never passes through an order. They
  // were credited to the ledger and then invisible to the performance report.
  for (const adjustment of paperState.adjustments || []) {
    if (adjustment?.kind !== 'dividend') continue
    const at = Date.parse(adjustment.at)
    if (!Number.isFinite(at) || now - at > days * 86_400_000) continue
    const day = new Date(at).toDateString()
    for (const record of adjustment.records || []) {
      const net = Number(record.net) || 0
      if (!net) continue
      const id = POOL_IDS.includes(record.pool) ? record.pool : 'unassigned'
      pools[id].realized += net
      const currency = String(record.currency || 'HKD').toUpperCase()
      const c = (byCurrency[currency] ||= blank())
      c.realized += net
      if (day === today) {
        pools[id].realizedToday += net
        c.realizedToday += net
      }
      if (record.pipeline) pipelineBucket(record.pipeline).realized += net
      const row = byDay.get(day) || { date: day, fills: 0, realized: 0, short: 0, long: 0 }
      row.realized += net
      byDay.set(day, row)
    }
  }

  for (const position of Object.values(paperState.positions || {})) {
    if (!(position.quantity > 0)) continue
    const id = POOL_IDS.includes(position.pool) ? position.pool : 'unassigned'
    const p = pools[id]
    const c = (byCurrency[String(position.currency || 'HKD').toUpperCase()] ||= blank())
    const last = Number(priceMap[position.symbol]?.lastDone)
    const mark = Number.isFinite(last) && last > 0 ? last : position.avgCost
    for (const bucket of [p, c]) {
      bucket.openPositions += 1
      bucket.openCost += position.avgCost * position.quantity
      bucket.openValue += mark * position.quantity
    }
  }

  for (const short of Object.values(paperState.shorts || {})) {
    if (!(short.quantity > 0)) continue
    const id = POOL_IDS.includes(short.pool) ? short.pool : 'unassigned'
    const p = pools[id]
    const c = (byCurrency[String(short.currency || 'HKD').toUpperCase()] ||= blank())
    const last = Number(priceMap[short.symbol]?.lastDone)
    const mark = Number.isFinite(last) && last > 0 ? last : short.avgPrice
    p.openPositions += 1
    c.openPositions += 1
    p.shortUnrealized += (short.avgPrice - mark) * short.quantity
    c.shortUnrealized += (short.avgPrice - mark) * short.quantity
  }

  for (const p of [...Object.values(pools), ...Object.values(byCurrency)]) {
    const decided = p.wins + p.losses
    p.winRate = decided > 0 ? p.wins / decided : null
    p.unrealized = p.openValue - p.openCost + p.shortUnrealized
  }
  for (const r of Object.values(byRole)) {
    const decided = r.wins + r.losses
    r.winRate = decided > 0 ? r.wins / decided : null
  }
  for (const t of Object.values(byTier)) {
    const decided = t.wins + t.losses
    t.winRate = decided > 0 ? t.wins / decided : null
  }
  for (const b of Object.values(byBook)) {
    const decided = b.wins + b.losses
    b.winRate = decided > 0 ? b.wins / decided : null
  }
  for (const b of Object.values(byPipeline)) {
    const decided = b.wins + b.losses
    b.winRate = decided > 0 ? b.wins / decided : null
  }

  // `date` is a toDateString() label ("Fri Jan 16 2026"), so a string compare
  // sorted by weekday, not by day. Parse it instead.
  const rows = [...byDay.values()].sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
  const currencies = Object.keys(byCurrency).sort()
  const totals = Object.values(pools).reduce(
    (acc, p) => {
      acc.fills += p.fills
      acc.realized += p.realized
      acc.fees += p.fees
      acc.commissionOnly += p.commissionOnly
      acc.taxes += p.taxes
      acc.unrealized += p.unrealized
      return acc
    },
    { fills: 0, realized: 0, fees: 0, commission: 0, commissionOnly: 0, taxes: 0, unrealized: 0 },
  )
  // Summing pools across currencies is only meaningful inside one currency; with
  // two or more, read `byCurrency` instead and treat these totals as a display
  // convenience. `mixedCurrency` says so instead of silently adding HKD to USD.
  totals.commission = totals.fees
  totals.mixedCurrency = currencies.length > 1
  totals.currencies = currencies

  return { pools, byDay: rows, byRole, byTier, byPipeline, byBook, byCurrency, totals, days }
}

/**
 * Turn realized results into a confidence adjustment, with the same rule as the
 * forecast ledger: nothing until there is a sample, +3pp when it works, -5pp
 * when it does not. Applied per role and per evidence tier.
 */
export function calibrationFromTrades(perf, { minSample = 5 } = {}) {
  const adjust = (decided, winRate) => {
    if (decided < minSample || winRate === null) return { delta: 0, sample: decided, winRate }
    if (winRate >= 0.7) return { delta: 0.03, sample: decided, winRate }
    if (winRate < 0.5) return { delta: -0.05, sample: decided, winRate }
    return { delta: 0, sample: decided, winRate }
  }
  const roles = {}
  for (const [role, r] of Object.entries(perf.byRole || {})) {
    roles[role] = { ...adjust(r.wins + r.losses, r.winRate), realized: r.realized, closed: r.wins + r.losses }
  }
  const tiers = {}
  for (const [tier, t] of Object.entries(perf.byTier || {})) {
    tiers[tier] = { ...adjust(t.wins + t.losses, t.winRate), realized: t.realized, closed: t.wins + t.losses }
  }
  return { roles, tiers, minSample }
}


function ledgerTime(order) {
  const stamp = Date.parse(order.filledAt || order.createdAt || '')
  return Number.isFinite(stamp) ? stamp : 0
}

function emptyLedgerStats() {
  return {
    fills: 0,
    buys: 0,
    sells: 0,
    closes: 0,
    wins: 0,
    losses: 0,
    winRate: null,
    realized: 0,
    commission: 0,
    volume: 0,
    avgHoldDays: null,
    firstFillAt: null,
    lastFillAt: null,
    best: null,
    worst: null,
    bySymbol: {},
  }
}

/**
 * One pipeline's trade log and result stats, straight from the paper ledger.
 *
 * Attribution: a pipeline owns the buys it placed (`order.pipeline`), and a sell
 * is credited to every pipeline in `order.realizedByPipeline` (a position can be
 * shared when two pipelines hold the same symbol). Shadow fills are included but
 * flagged with `book`, exactly like `performanceOf`'s byBook split — a simulation
 * result must never be presented as a live one.
 *
 * @param {object} paperState ledger state
 * @param {string} pipelineId e.g. PL000001
 * @param {{limit?: number}} opts
 */
export function pipelineLedger(paperState, pipelineId, { limit = 50 } = {}) {
  const id = String(pipelineId || '').trim().toUpperCase()
  const stats = emptyLedgerStats()
  const fills = []
  const buysBySymbol = new Map()
  const holdSamples = []
  const symbolBucket = (symbol) =>
    (stats.bySymbol[symbol] ||= { symbol, fills: 0, closes: 0, wins: 0, losses: 0, realized: 0, buyNotional: 0 })

  const orders = (paperState?.orders || [])
    .filter((order) => order && order.status === 'Filled')
    .sort((a, b) => ledgerTime(a) - ledgerTime(b))

  for (const order of orders) {
    const owner = order.pipeline ? String(order.pipeline).toUpperCase() : ''
    const split = order.realizedByPipeline && typeof order.realizedByPipeline === 'object' ? order.realizedByPipeline : null
    const sharedRealized = split && Object.prototype.hasOwnProperty.call(split, id) ? Number(split[id]) || 0 : null
    const mine = owner === id
    if (!mine && sharedRealized === null) continue

    const filledAt = ledgerTime(order)
    const at = filledAt ? new Date(filledAt).toISOString() : null
    const quantity = Number(order.filledQuantity ?? order.quantity ?? 0) || 0
    const price = Number(order.avgFillPrice) || 0
    const notional = price * quantity
    const commission = Number(order.commission) || 0
    const side = order.side === 'Sell' ? 'Sell' : 'Buy'
    const realized = side === 'Sell' ? (sharedRealized !== null ? sharedRealized : Number(order.realizedPnl) || 0) : null

    fills.push({
      id: order.id,
      at,
      symbol: order.symbol,
      side,
      quantity,
      price,
      notional,
      commission,
      realized,
      book: order.book === 'shadow' ? 'shadow' : 'paper',
      pool: order.pool || null,
      currency: order.currency || null,
      ticketId: order.ticketId || null,
      role: order.role || null,
    })

    stats.fills += 1
    stats.commission += commission
    stats.volume += notional
    if (!stats.firstFillAt || (at && at < stats.firstFillAt)) stats.firstFillAt = at
    if (!stats.lastFillAt || (at && at > stats.lastFillAt)) stats.lastFillAt = at

    const bucket = symbolBucket(order.symbol)
    bucket.fills += 1

    if (side === 'Buy') {
      stats.buys += 1
      bucket.buyNotional += notional
      const list = buysBySymbol.get(order.symbol) || []
      list.push({ at: filledAt, quantity, price })
      buysBySymbol.set(order.symbol, list)
    } else {
      stats.sells += 1
      stats.closes += 1
      stats.realized += realized
      bucket.closes += 1
      bucket.realized += realized
      if (realized > 0) {
        stats.wins += 1
        bucket.wins += 1
      } else if (realized < 0) {
        stats.losses += 1
        bucket.losses += 1
      }
      // Holding period: earliest un-consumed buy of that symbol → this sell.
      const stack = buysBySymbol.get(order.symbol) || []
      if (stack.length && filledAt) {
        let remaining = quantity
        while (remaining > 0 && stack.length) {
          const head = stack[0]
          if (!head.at) break
          const days = (filledAt - head.at) / 86_400_000
          if (Number.isFinite(days) && days >= 0) holdSamples.push(days)
          const used = Math.min(remaining, head.quantity)
          head.quantity -= used
          remaining -= used
          if (head.quantity <= 0) stack.shift()
        }
      }
      if (!stats.best || realized > stats.best.realized) stats.best = { id: order.id, symbol: order.symbol, at, realized }
      if (!stats.worst || realized < stats.worst.realized) stats.worst = { id: order.id, symbol: order.symbol, at, realized }
    }
  }

  const decided = stats.wins + stats.losses
  stats.winRate = decided > 0 ? stats.wins / decided : null
  stats.avgHoldDays = holdSamples.length
    ? holdSamples.reduce((sum, days) => sum + days, 0) / holdSamples.length
    : null

  const newestFirst = fills.slice().reverse().slice(0, Math.max(1, Math.min(Number(limit) || 50, 500)))
  return { pipelineId: id, fills: newestFirst, stats }
}
