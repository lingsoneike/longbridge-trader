// Fill realism for the simulated ledger: traded volume and queue position.
//
// Background: `sweep()` filled any resting order the moment the last price
// touched the limit, for the whole quantity, regardless of how much the market
// actually traded. A 5,000-share order in a name that trades 2,000 shares a day
// filled instantly at the touch — and those fills are what `learning` calibrates
// confidence against, so the optimism compounded.
//
// Two constraints, both optional-by-input (a quote without volume cannot be
// simulated honestly, so the caller falls back and records that it did):
//
//  1. Participation: an order may only fill a fraction of the volume that traded
//     after it joined the queue. `baseline` is the day-cumulative volume at the
//     moment the order was placed; the allowance grows as the day trades.
//  2. Queue: touching your limit is not filling. Behind the queue you only get
//     filled when the price trades *through* your limit, which is what the
//     `fillOnTouch: false` default encodes.
//
// Day boundary: quotes carry day-cumulative volume, so a new session has to
// reset the baseline to zero. The date key is the UTC date, a deliberate
// approximation — the worst case is one session of double counting around
// midnight UTC, far smaller than the error it replaces.

export const DEFAULT_PARTICIPATION_RATE = 0.05

/** UTC date key for day-cumulative volume. */
export function volumeDayKey(now = Date.now()) {
  const at = new Date(now)
  // An unparseable timestamp must not take the sweep down with it: no key means
  // "cannot tell which session this is", which resets the baseline.
  if (Number.isNaN(at.getTime())) return null
  return at.toISOString().slice(0, 10)
}

/**
 * How many shares this order may still fill this session.
 * @param {{quantity:number, filledQuantity?:number, volume?:number|null, baseline?:number|null, participationRate?:number}} input
 * @returns {{known:boolean, room:number|null, allowedTotal:number|null, rate:number}}
 */
export function volumeRoom({ quantity, filledQuantity = 0, volume, baseline = null, participationRate } = {}) {
  const rate = Number(participationRate)
  const effective = Number.isFinite(rate) && rate > 0 ? Math.min(1, rate) : DEFAULT_PARTICIPATION_RATE
  // null / undefined / '' mean "the quote did not say", which is different from a
  // reported zero: Number(null) is 0 and would read as "nothing traded".
  const missingVolume = volume === null || volume === undefined || volume === ''
  const traded = Number(volume)
  if (missingVolume || !Number.isFinite(traded)) {
    // No volume in the quote: the constraint cannot be applied. Say so instead of
    // pretending the order is small.
    return { known: false, room: null, allowedTotal: null, rate: effective }
  }
  if (traded <= 0) {
    // A quote that reports zero traded volume is an answer, not a missing value:
    // nothing traded, so there is nothing to participate in.
    return { known: true, room: 0, allowedTotal: 0, rate: effective }
  }
  const start = Number(baseline)
  const from = Number.isFinite(start) && start >= 0 ? Math.min(start, traded) : 0
  const allowedTotal = Math.floor((traded - from) * effective)
  const filled = Number(filledQuantity) > 0 ? Number(filledQuantity) : 0
  return { known: true, room: Math.max(0, allowedTotal - filled), allowedTotal, rate: effective }
}

/**
 * Baseline to use for this order in this session: a new trading day resets the
 * cumulative volume, so yesterday's baseline must not be subtracted from it.
 * @returns {{baseline:number, reset:boolean}}
 */
export function volumeBaseline({ order, volume, dayKey, previousDayKey }) {
  const traded = Number(volume)
  const current = Number.isFinite(traded) && traded > 0 ? traded : 0
  if (!previousDayKey || previousDayKey !== dayKey) return { baseline: 0, reset: true }
  const stored = Number(order?.volumeAtPlace)
  return { baseline: Number.isFinite(stored) && stored >= 0 ? stored : 0, reset: false }
}

/**
 * Does the price actually get through the limit?
 * A buy at 10.00 is filled by a print at 9.99, not by one at 10.00: at 10.00 it
 * is your own queue position that has to trade first.
 */
export function crossesQueue({ side, last, limit, fillOnTouch = false }) {
  const price = Number(last)
  const target = Number(limit)
  if (!Number.isFinite(price) || !Number.isFinite(target) || target <= 0) return false
  if (fillOnTouch) return side === 'Buy' ? price <= target : price >= target
  return side === 'Buy' ? price < target : price > target
}

/** One sentence for order detail / panel hints. */
export function describeFillLimits({ participationRate, fillOnTouch }) {
  const rate = Number(participationRate)
  // Describe what will actually happen: an unset rate means the default applies,
  // not that the constraint is off.
  const effective = Number.isFinite(rate) && rate > 0 ? Math.min(1, rate) : DEFAULT_PARTICIPATION_RATE
  const percent = `${(effective * 100).toFixed(0)}%`
  return `模拟盘成交约束：每笔最多吃掉成交量的 ${percent}；${fillOnTouch ? '触及限价即成交' : '需穿价才成交（排队）'}`
}
