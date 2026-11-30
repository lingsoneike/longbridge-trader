import { scopedTradePerf, tradeDeltaOf } from '../../lib/confidence-trade.js'
import { suite } from './_harness.mjs'

const s = suite('confidence-trade')

const perf = {
  byRole: { short: { wins: 7, losses: 3, winRate: 0.7, realized: 900 } },
  byTier: { filing: { wins: 2, losses: 1 } },
  byPipeline: {
    PL000001: { wins: 2, losses: 4, winRate: 1 / 3, realized: -120 },
  },
}

s.test('scopedTradePerf keeps only the pipeline row when the pipeline has trades', () => {
  const scoped = scopedTradePerf(perf, 'PL000001', 'long')
  if (scoped.byRole.long.wins !== 2 || scoped.byRole.long.losses !== 4) throw new Error('pipeline row not used')
  if (scoped.byRole.long.realized !== -120) throw new Error('realized missing')
  if (Object.keys(scoped.byTier).length !== 0) throw new Error('tiers must not leak across scopes')
  if (scoped.byRole.short) throw new Error('other roles must not leak across scopes')
})

s.test('a pipeline with no closed trades gets an empty slice, not the account record', () => {
  const empty = scopedTradePerf(perf, 'PL000002', 'short')
  if (empty.byRole.short) throw new Error('a new pipeline must not inherit the account win rate')
  if (Object.keys(empty.byTier).length !== 0) throw new Error('tiers must stay empty')
  if (scopedTradePerf(perf, null, 'short') !== perf) throw new Error('no pipeline still uses the account record')
})

s.test('scopedTradePerf defaults the role label to short', () => {
  const scoped = scopedTradePerf(perf, 'PL000001', null)
  if (!scoped.byRole.short) throw new Error('role should default to short')
})

s.test('tradeDeltaOf reads the role delta and ignores junk', () => {
  if (tradeDeltaOf({ roles: { long: { delta: 0.04 } } }, 'long') !== 0.04) throw new Error('delta missing')
  if (tradeDeltaOf({ roles: { long: { delta: '0.02' } } }, 'long') !== 0.02) throw new Error('numeric strings should work')
  if (tradeDeltaOf({ roles: {} }, 'short') !== 0) throw new Error('missing role should be 0')
  if (tradeDeltaOf(null, 'short') !== 0) throw new Error('null trades should be 0')
  if (tradeDeltaOf({ roles: { short: { delta: NaN } } }, 'short') !== 0) throw new Error('NaN should be 0')
})

await s.run()
