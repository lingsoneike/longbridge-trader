import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createExecPaper } from '../../lib/exec-paper.js'

const order = { symbol: '700.HK', side: 'Buy', quantity: 100 }
const meta = { book: 'paper' }
const ok = (over = {}) => ({
  placePaper: async () => ({ ok: true, order: { id: 'P1' }, message: '已成交 100 股。' }),
  releaseTicket: () => ({ ok: true }),
  persistState: () => true,
  burnJournal: { unburn: () => {} },
  audit: () => {},
  auditFile: '/tmp/audit.jsonl',
  rememberOrder: () => {},
  describeOrder: () => '买 700.HK 100 股',
  ...over,
})

const args = { order, quote: { lastDone: 400 }, pending: { role: 'long' }, meta, ticketId: 'T1', mode: 'paper', shadow: false }

const s = suite('exec-paper')
s.test('createExecPaper needs its collaborators', () => {
  assert.throws(() => createExecPaper({}), /placePaper/)
})

s.test('a fill returns the paper response and records the order', async () => {
  const calls = []
  const run = createExecPaper(
    ok({
      rememberOrder: (row) => calls.push(['remember', row.ticketId]),
      audit: (file, entry) => calls.push([entry.event, entry.orderId]),
    }),
  )
  const text = await run(args)
  assert.match(text, /^\[paper\] 已按票据 T1 执行：买 700\.HK 100 股/)
  assert.match(text, /模拟盘，未产生真实交易/)
  assert.ok(!text.includes('影子单'))
  assert.deepEqual(calls, [['remember', 'T1'], ['ticket.executed', 'P1']])
})

s.test('a shadow fill says so and carries the model note', async () => {
  const run = createExecPaper(ok({ placePaper: async () => ({ ok: true, order: { id: 'P1' }, message: 'x', warning: '注意流动性' }) }))
  const text = await run({ ...args, shadow: true, meta: { book: 'shadow' } })
  assert.match(text, /^\[shadow\]/)
  assert.match(text, /影子单/)
  assert.match(text, /⚠️ 注意流动性/)
})

s.test('a rejection releases, persists, un-burns and audits before throwing', async () => {
  const calls = []
  const run = createExecPaper(
    ok({
      placePaper: async () => ({ ok: false, code: 'NO_CASH', message: '现金不够。' }),
      releaseTicket: (id, info) => {
        calls.push(['release', id, info.reason])
        return { ok: true }
      },
      persistState: () => {
        calls.push('persist')
        return true
      },
      burnJournal: { unburn: (id) => calls.push(['unburn', id]) },
      audit: (file, entry) => calls.push([entry.event, entry.reason]),
    }),
  )
  await assert.rejects(() => run(args), /\[NO_CASH\] 现金不够。/)
  assert.deepEqual(calls, [['release', 'T1', 'NO_CASH: 现金不够。'], 'persist', ['unburn', 'T1'], ['ticket.released', 'NO_CASH']])
})

s.test('a failed release does not un-burn or audit a release that did not happen', async () => {
  const calls = []
  const run = createExecPaper(
    ok({
      placePaper: async () => ({ ok: false, code: 'NO_CASH', message: '现金不够。' }),
      releaseTicket: () => {
        calls.push('release')
        return { ok: false }
      },
      burnJournal: { unburn: () => calls.push('unburn') },
      persistState: () => {
        calls.push('persist')
        return true
      },
    }),
  )
  await assert.rejects(() => run(args), /NO_CASH/)
  assert.deepEqual(calls, ['release'])
})

s.test('a failed persist after release keeps the burn (no un-burn)', async () => {
  const calls = []
  const run = createExecPaper(
    ok({
      placePaper: async () => ({ ok: false, code: 'MARKET_CLOSED', message: '休市。' }),
      releaseTicket: () => ({ ok: true }),
      persistState: () => false,
      burnJournal: { unburn: () => calls.push('unburn') },
    }),
  )
  await assert.rejects(() => run(args), /MARKET_CLOSED/)
  assert.deepEqual(calls, [])
})

await s.run()
