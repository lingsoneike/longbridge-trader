import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createCancelOrder } from '../../lib/tools/cancel-order.js'
import { paperJournalRef } from '../../lib/paper-journal-scope.js'

const creds = { appKey:'fixture', appSecret:'local', accessToken:'test' }
const paperRef = paperJournalRef(creds)

const s = suite('tool-cancel-order')

function harness({ mode = 'paper', paperOnly = false, tokenCrew = null, crews = [], orders = [], liveOrders = [], cancel = null, closedCrew = false, otherPipeline = null, failCancel = false } = {}) {
  const audits = []
  const calls = []
  const paper = {
    state: { orders },
    cancel(orderId) {
      calls.push(['paper.cancel', orderId])
      if (cancel) return cancel(orderId)
      const order = orders.find((o) => o.id === orderId)
      return { ok: true, message: `已撤销 ${orderId}。`, order }
    },
  }
  const execute = createCancelOrder({
    paperOnly,
    modeOf: () => mode,
    paperOnlyRefusal: ({ paperOnly, mode }) => (paperOnly && mode !== 'paper' ? '[PAPER_ONLY] 只允许模拟盘。' : null),
    crewByExactToken: (token) => {
      calls.push(['crewByToken', token])
      return token === 'good' ? (otherPipeline ? { ...(tokenCrew || {}), pipeline: otherPipeline } : tokenCrew) || (closedCrew ? { enabled: false, pipeline: 'PL9' } : { enabled: true, pipeline: 'PL1' }) : null
    },
    confirmPhraseMatches: (args, phrase, opts) => {
      const raw = String(args?.confirm || '')
      return opts?.ci ? raw.toUpperCase() === phrase.toUpperCase() : raw.trim() === phrase
    },
    humanOnly: () => {
      throw new Error('HUMAN_ONLY')
    },
    crews: { items: crews },
    persisted: { liveOrders },
    liveIntentFor: (rows, orderId) => rows.find((row) => String(row.orderId) === orderId) || null,
    isOurLiveOrder: (rows, orderId) => rows.some((row) => String(row.orderId) === orderId),
    brokerPaperAccount: async () => ({ creds }),
    contexts: () => ({ trade: { cancelOrder: async (id) => { calls.push(['broker.cancel', id]); if (failCancel) throw new Error('boom') } } }),
    requireCredentials: async () => ({ token: 'live' }),
    withTimeout: async (p) => await p,
    quoteTimeoutMs: 5000,
    audit: (file, entry) => audits.push([file, entry]),
    auditFile: 'C:/audit.jsonl',
    auditStrict: (file, entry) => audits.push([file, { ...entry, strict: true }]),
    explainError: (error) => `explained: ${error.message}`,
    paper,
    cancelShape: (order) => ({ canceled: true, filled: order.filledQuantity || 0, remaining: Math.max(0, (order.quantity || 0) - (order.filledQuantity || 0)) }),
    releaseUnfilledNotional: () => 100,
    unbumpDaily: (...a) => calls.push(['unbumpDaily', ...a]),
    unbumpPipelineDaily: (...a) => calls.push(['unbumpPipelineDaily', ...a]),
    persistState: () => calls.push(['persist']),
  })
  return { execute, audits, calls, paper }
}

s.test('an empty order id is rejected first', async () => {
  const h = harness()
  await assert.rejects(() => h.execute({}), /orderId 不能为空/)
})

s.test('paper-only mode refuses cancels outside the local book', async () => {
  const h = harness({ mode: 'live', paperOnly: true })
  await assert.rejects(() => h.execute({ orderId: 'P000001' }), /PAPER_ONLY/)
})

s.test('an unknown crew token is refused', async () => {
  const h = harness()
  await assert.rejects(() => h.execute({ orderId: 'P000001', crew: 'bad' }), /CREW_REQUIRED/)
})

s.test('CANCEL_ANY is human-only on the tool path', async () => {
  const h = harness()
  await assert.rejects(() => h.execute({ orderId: 'P000001', confirm: 'cancel_any' }), /HUMAN_ONLY/)
})

s.test('paper cancel returns the filled/remaining shape and releases notional', async () => {
  const h = harness({
    orders: [{ id: 'P000001', pipeline: null, quantity: 100, filledQuantity: 40 }],
  })
  const text = await h.execute({ orderId: 'P000001' })
  assert.match(text, /已撤销 P000001/)
  assert.match(text, /结果：\{"canceled":true,"filled":40,"remaining":60\}/)
  assert.ok(h.calls.some((c) => c[0] === 'persist'))
  assert.ok(h.audits.some(([f, e]) => e.event === 'cancel.daily-released' && e.released === 100))
})

s.test('a crew-owned order needs its crew token', async () => {
  const h = harness({
    orders: [{ id: 'P000002', pipeline: 'PL000001', quantity: 100, filledQuantity: 0 }],
    crews: [{ id: 'CR1', pipeline: 'PL000001', enabled: true }],
  })
  await assert.rejects(() => h.execute({ orderId: 'P000002' }), /\[CREW_REQUIRED\] 管线 PL000001/)
})

s.test('a live order that is not ours is refused', async () => {
  const h = harness({ mode: 'live', liveOrders: [{ orderId: 'X1', pipeline: null }] })
  await assert.rejects(() => h.execute({ orderId: 'X9' }), /ORDER_NOT_OURS/)
})

s.test('our live order is cancelled with an audit intent first', async () => {
  const h = harness({ mode: 'live', liveOrders: [{ orderId: 'X1', pipeline: null }] })
  const text = await h.execute({ orderId: 'X1' })
  assert.match(text, /已向长桥提交撤单请求：X1/)
  assert.equal(h.audits[0][1].event, 'cancel.live')
  assert.equal(h.audits[0][1].phase, 'request')
  assert.equal(h.audits[0][1].strict, true)
})

s.test('broker-paper only cancels its own recorded order', async () => {
  const h = harness({ mode: 'broker-paper', liveOrders: [{ orderId: 'B1', venue: 'broker-paper', paperRef, pipeline: null }] })
  const text = await h.execute({ orderId: 'B1' })
  assert.match(text, /已向长桥模拟账户提交撤单请求：B1/)
  const other = harness({ mode: 'broker-paper', liveOrders: [{ orderId: 'B1', venue: 'live', pipeline: null }] })
  await assert.rejects(() => other.execute({ orderId: 'B1' }), /ORDER_NOT_OURS/)
})


s.test('a legacy, different credential, duplicate or paper-only id cannot authorize a cancellation', async () => {
  const row = { orderId:'B1', venue:'broker-paper', paperRef }
  for (const [mode, liveOrders] of [['live',[row]], ['broker-paper',[{...row,paperRef:null}]],
    ['broker-paper',[{...row,paperRef:'b'.repeat(64)}]], ['broker-paper',[row,{...row}]]]) {
    const h = harness({ mode, liveOrders })
    await assert.rejects(h.execute({ orderId:'B1' }), /ORDER_NOT_OURS/)
    assert.deepEqual(h.calls, [])
  }
})

s.test('a closed crew token is refused with CREW_CLOSED', async () => {
  const h = harness({ closedCrew: true })
  await assert.rejects(() => h.execute({ orderId: 'P000001', crew: 'good' }), /CREW_CLOSED/)
})

s.test('a crew token from another pipeline is refused', async () => {
  const h = harness({
    orders: [{ id: 'P000003', pipeline: 'PL000001', quantity: 100, filledQuantity: 0 }],
    tokenCrew: { enabled: true, pipeline: 'PL000002' },
  })
  await assert.rejects(() => h.execute({ orderId: 'P000003', crew: 'good' }), /CREW_SCOPE.*PL000001/)
})

s.test('a broker-paper cancel failure is reported and audited', async () => {
  const h = harness({ mode: 'broker-paper', liveOrders: [{ orderId: 'B1', venue: 'broker-paper', paperRef, pipeline: null }], failCancel: true })
  await assert.rejects(() => h.execute({ orderId: 'B1' }), /explained: boom/)
  assert.ok(h.audits.some(([, e]) => e.event === 'cancel.broker-paper' && e.ok === false))
})

s.test('a live cancel failure is reported and audited', async () => {
  const h = harness({ mode: 'live', liveOrders: [{ orderId: 'X1', pipeline: null }], failCancel: true })
  await assert.rejects(() => h.execute({ orderId: 'X1' }), /explained: boom/)
  assert.ok(h.audits.some(([, e]) => e.event === 'cancel.live' && e.ok === false))
})

s.test('a paper cancel refusal keeps its code prefix', async () => {
  const h = harness({ cancel: () => ({ ok: false, code: 'ORDER_NOT_OPEN', message: '不是挂单' }) })
  await assert.rejects(() => h.execute({ orderId: 'P000001' }), /\[ORDER_NOT_OPEN\] 不是挂单/)
})

await s.run()
