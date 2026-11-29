import {
  closedTradesFromOrders,
  entryLocks,
  lockReason,
  protectionBlock,
  protectionRules,
  protectionStatus,
} from '../../lib/protection-view.js'
import { suite } from './_harness.mjs'

const s = suite('protection-view')

s.test('closedTradesFromOrders keeps filled rows with a finite pnl and an ISO time', () => {
  const rows = closedTradesFromOrders([
    { status: 'Filled', symbol: '700.HK', realizedPnl: -120, realizedPct: -2.4, filledAt: '2026-11-26T02:00:00Z' },
    { status: 'Filled', symbol: '9988.HK', realizedPnl: '15', updatedAt: '2026-11-26T03:00:00Z' },
    { status: 'New', symbol: 'AAPL.US', realizedPnl: 5, filledAt: '2026-11-26T02:00:00Z' },
    { status: 'Filled', symbol: 'BAD', realizedPnl: 'nope', filledAt: '2026-11-26T02:00:00Z' },
    { status: 'Filled', symbol: 'NOTIME', realizedPnl: 1 },
  ])
  if (rows.length !== 2) throw new Error(`expected 2 rows, got ${rows.length}`)
  if (rows[0].pnl !== -120 || rows[0].pnlPct !== -2.4) throw new Error('first row mismatch')
  if (rows[1].pnl !== 15) throw new Error('numeric string pnl should be kept')
  if (rows[0].closedAt !== Date.parse('2026-11-26T02:00:00Z')) throw new Error('closedAt should be epoch ms')
})

s.test('entryLocks matches the global scope and the exact symbol case-insensitively', () => {
  const active = [
    { scope: 'global', code: 'STOPLOSS_GUARD', until: 1 },
    { scope: '700.HK', code: 'COOLDOWN', until: 2 },
    { scope: '9988.HK', code: 'COOLDOWN', until: 3 },
  ]
  const locks = entryLocks(active, '700.hk')
  if (locks.length !== 2) throw new Error(`expected 2 locks, got ${locks.length}`)
  if (locks[1].code !== 'COOLDOWN') throw new Error('symbol lock missing')
  if (entryLocks(null, '700.HK').length !== 0) throw new Error('null active should be empty')
})

s.test('lockReason renders one clause per lock with an ISO unlock time', () => {
  const text = lockReason([
    { code: 'STOPLOSS_GUARD', status: 'HALF_OPEN', reason: '3 笔止损', until: Date.parse('2026-11-29T10:00:00Z') },
  ])
  if (!text.includes('STOPLOSS_GUARD（HALF_OPEN：3 笔止损，解除 2026-11-29T10:00:00.000Z）')) {
    throw new Error(`unexpected text: ${text}`)
  }
  if (lockReason([]) !== '') throw new Error('empty locks should render empty text')
})

s.test('protectionRules lists enabled rules in display order and skips disabled ones', () => {
  const rules = protectionRules({
    stoplossGuard: { enabled: true },
    maxDrawdown: { enabled: false },
    cooldown: { enabled: true },
  })
  if (rules.join(',') !== '止损保护,平仓冷却') throw new Error(`unexpected rules: ${rules}`)
  if (protectionRules(null).length !== 0) throw new Error('null config should enable nothing')
})

s.test('protectionStatus distinguishes locked and unlocked states', () => {
  if (protectionStatus([]) !== '当前没有解锁中的保护') throw new Error('empty status mismatch')
  const text = protectionStatus([{ scope: 'global', code: 'STOPLOSS_GUARD', until: Date.parse('2026-11-29T10:00:00Z') }])
  if (text !== '当前锁定 1 条：global:STOPLOSS_GUARD→2026-11-29T10:00:00.000Z') {
    throw new Error(`unexpected status: ${text}`)
  }
})

s.test('protectionBlock copies the panel fields with ISO timestamps', () => {
  const config = { cooldown: { enabled: true } }
  const block = protectionBlock(config, [
    { scope: '700.HK', code: 'COOLDOWN', reason: '刚平仓', status: 'OPEN', until: Date.parse('2026-11-29T10:00:00Z'), extra: 'drop me' },
  ])
  if (block.config !== config) throw new Error('config should be passed through')
  if (block.active.length !== 1) throw new Error('lock missing')
  if (block.active[0].until !== '2026-11-29T10:00:00.000Z') throw new Error('until should be ISO')
  if ('extra' in block.active[0]) throw new Error('unknown fields should not leak into the snapshot')
})

await s.run()
