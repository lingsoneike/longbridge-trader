// Daily and per-pipeline usage counters.
//
// All buckets are keyed by currency and roll over on the exchange trading day.
// They are also split by venue: the local paper book keeps its own counters, so
// paper trading can never spend the broker's daily cap and a paper reset can
// never hand a live account a fresh quota.
// These functions are pure apart from the injected `persistState`; `index.js`
// only supplies the current runtime state and a way to save it.

import {
  bumpDaily as bumpStateDaily,
  bumpPipelineDaily as bumpPipelineState,
  dailyOf,
  pipelineDailyOf as pipelineDailyOfState,
  unbumpDaily as unbumpStateDaily,
  unbumpPipelineDaily as unbumpPipelineState,
} from './state.js'
import { limitFor } from './risk.js'

export function createUsage({ persisted, settings, persistState, now = Date.now, venueOf = () => 'broker' }) {
  const venue = () => (venueOf() === 'paper' ? 'paper' : 'broker')
  const dailyFor = (currency, at = venue()) => dailyOf(persisted, currency, now(), at)

  /** Per-currency daily usage for the venue that is trading now. */
  function dailyUsage() {
    const at = venue()
    const out = {}
    for (const currency of ['HKD', 'USD', 'CNH']) {
      out[currency] = {
        ...dailyFor(currency, at),
        limit: limitFor(settings.maxDailyOrders, currency),
        notionalLimit: limitFor(settings.maxDailyNotional, currency),
      }
    }
    return out
  }

  function bumpDaily(notional = 0, currency = 'HKD') {
    const row = bumpStateDaily(persisted, currency, { notional, venue: venue() })
    persistState()
    return row.count
  }

  function dailyCount(currency = 'HKD') {
    return dailyFor(currency).count
  }

  /** Give a reserved daily slot back when the broker rejected the order outright. */
  function unbumpDaily(notional = 0, currency = 'HKD') {
    unbumpStateDaily(persisted, currency, { notional, venue: venue() })
    persistState()
  }

  function dailyNotionalToday(currency = 'HKD') {
    return dailyFor(currency).notional
  }

  function pipelineDailyOf(pipelineId, currency = 'HKD') {
    return pipelineDailyOfState(persisted, pipelineId, currency, now(), venue())
  }

  function bumpPipelineDaily(pipelineId, notional = 0, currency = 'HKD') {
    if (!pipelineId) return
    bumpPipelineState(persisted, pipelineId, currency, { notional, venue: venue() })
    persistState()
  }

  /** Reverse one bumpPipelineDaily, used when a reserved live slot never filled. */
  function unbumpPipelineDaily(pipelineId, notional = 0, currency = 'HKD') {
    if (!pipelineId) return
    unbumpPipelineState(persisted, pipelineId, currency, { notional, venue: venue() })
  }

  return {
    venue,
    dailyFor,
    dailyUsage,
    bumpDaily,
    dailyCount,
    unbumpDaily,
    dailyNotionalToday,
    pipelineDailyOf,
    bumpPipelineDaily,
    unbumpPipelineDaily,
  }
}
