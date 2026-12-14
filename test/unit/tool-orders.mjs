import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createOrdersTool } from '../../lib/tools/orders.js'

const s = suite('tools/orders')
const table = (rows) => rows.map((r) => r.join(' | ')).join('\n')
const qty = (v) => String(v)
const price = (v) => Number(v || 0).toFixed(2)
const ts = (v) => (v ? String(v) : '2026-11-30T02:00:00Z')
const tradingDayKey = (currency, at) => new Date(at).toISOString().slice(0, 10)

function make(overrides = {}) {
  return createOrdersTool({
    modeOf: () => 'paper',
    brokerPaperAccount: async () => ({ creds: {}, trade: {} }),
    paper: { state: { orders: [] } },
    persisted: { liveOrders: [] },
    clampLimit: (v) => Math.min(100, Math.max(1, Math.round(Number(v) || 20))),
    formatPaperOrderDetail: (o) => `DETAIL ${o.id}`,
    formatLiveOrderDetail: (d) => `LIVE DETAIL ${d.orderId}`,
    filterOrderRows: (rows) => rows,
    currencyOfSymbol: () => 'HKD',
    tradingDayKey,
    sessionNow: () => Date.parse('2026-11-30T02:00:00Z'),
    qty,
    price,
    ts,
    table,
    credentials: async () => ({ creds: null }),
    contexts: () => ({ trade: {} }),
    withTimeout: (p) => p,
    settings: { quoteTimeoutMs: 5000 },
    syncLiveIntents: async () => 0,
    loadSdk: () => ({ OrderStatus: {} }),
    enumName: (e, v) => `S:${v}`,
    ...overrides,
  })
}

s.test('paper detail looks up the order and reports a miss', async () => {
  const tool = make({ paper: { state: { orders: [{ id: 'P1' }] } } })
  assert.equal(await tool({ scope: 'detail', orderId: 'P1' }), 'DETAIL P1')
  await assert.rejects(() => tool({ scope: 'detail', orderId: 'nope' }), /模拟盘没有订单 nope/)
})

s.test('paper today follows the exchange day and truncates at limit', async () => {
  const orders = [
    { id: 'P1', symbol: '700.HK', side: 'Buy', quantity: 100, limitPrice: 410, status: 'New', createdAt: '2026-11-30T02:00:00Z' },
    { id: 'P2', symbol: '700.HK', side: 'Sell', quantity: 100, avgFillPrice: 420, status: 'Filled', createdAt: '2026-11-30T03:00:00Z' },
    { id: 'P3', symbol: '700.HK', side: 'Buy', quantity: 100, limitPrice: 400, status: 'Filled', createdAt: '2026-11-20T02:00:00Z' },
  ]
  const text = await make({ paper: { state: { orders } }, clampLimit: () => 1 })({ scope: 'today' })
  assert.match(text, /【模拟盘 今日订单】/)
  assert.match(text, /P2 \| 700\.HK \| 卖出 \| 100 \| 420\.00 \| 模拟盘 \| Filled/)
  assert.doesNotMatch(text, /P3/)
  assert.doesNotMatch(text, /P1/)
  assert.match(text, /已截断：返回 1\/2 条/)
})

s.test('paper with no orders says so', async () => {
  assert.equal(await make()({ scope: 'today' }), '（没有订单）')
})

s.test('live without creds lists only shadow orders and truncates', async () => {
  const orders = [
    { id: 'S1', symbol: '700.HK', side: 'Buy', quantity: 10, limitPrice: 400, status: 'Filled', book: 'shadow', createdAt: '2026-11-30T02:00:00Z' },
    { id: 'S2', symbol: '700.HK', side: 'Sell', quantity: 10, limitPrice: 410, status: 'Filled', book: 'shadow', createdAt: '2026-11-30T03:00:00Z' },
  ]
  const text = await make({ modeOf: () => 'live', paper: { state: { orders } }, clampLimit: () => 1 })({})
  assert.match(text, /没有长桥 OpenAPI 凭证/)
  assert.match(text, /S2/)
  assert.doesNotMatch(text, /S1/)
  assert.match(text, /已截断：返回 1\/2 条/)
  const empty = await make({ modeOf: () => 'live' })({})
  assert.match(empty, /还没有影子单/)
})

s.test('broker today renders orders, unknown intents and the truncation note', async () => {
  const text = await make({
    modeOf: () => 'live',
    credentials: async () => ({ creds: { token: 'l' } }),
    contexts: () => ({
      trade: {
        todayOrders: async () => [
          { orderId: 'B1', symbol: '700.HK', side: 1, quantity: 100, executedQuantity: 100, price: 410, status: 5, submittedAt: '2026-11-30T02:00:00Z', remark: 'lbt:T1' },
          { orderId: 'B2', symbol: '700.HK', side: 2, quantity: 100, executedQuantity: 0, price: null, status: 3, submittedAt: '2026-11-30T03:00:00Z' },
        ],
      },
    }),
    persisted: { liveOrders: [{ ticketId: 'T9', symbol: '700.HK', side: 'Buy', quantity: 100, state: 'submitting', at: 1764468000000, clientRequestId: 'abcdefghijk' }] },
    clampLimit: () => 1,
  })({ scope: 'today' })
  assert.match(text, /【实盘订单】/)
  assert.match(text, /B1 \| 700\.HK \| 买入 \| 100\/100 \| 410\.00 \| S:5/)
  assert.match(text, /（券商未回报）/)
  assert.match(text, /提交中\/未知/)
  assert.doesNotMatch(text, /B2/)
  assert.match(text, /已截断：返回 1\/2 条/)
})

s.test('broker-paper reads the paper account, never the live credentials', async () => {
  let liveCalled = false
  const text = await make({
    modeOf: () => 'broker-paper',
    brokerPaperAccount: async () => ({
      creds: { token: 'p' },
      trade: {
        todayOrders: async () => [
          { orderId: 'PB1', symbol: '700.HK', side: 1, quantity: 100, executedQuantity: 0, price: 400, status: 3, submittedAt: '2026-11-30T02:00:00Z' },
        ],
      },
    }),
    credentials: async () => {
      liveCalled = true
      return { creds: { token: 'l' } }
    },
    contexts: () => {
      throw new Error('live contexts must not be opened in broker-paper')
    },
  })({ scope: 'today' })
  assert.match(text, /【长桥模拟盘订单】/)
  assert.match(text, /PB1/)
  assert.equal(liveCalled, false)
})

s.test('broker detail requires an orderId', async () => {
  const tool = make({ modeOf: () => 'live', credentials: async () => ({ creds: { token: 'l' } }) })
  await assert.rejects(() => tool({ scope: 'detail' }), /必须给 orderId/)
})

s.test('a stale account response or filtered result cannot reconcile or escape',async()=>{
  let epoch=0, sync=0
  const change=async()=>{epoch++;return []}
  const base={modeOf:()=> 'broker-paper', epochOf:()=>epoch, syncLiveIntents:()=>{sync++}, credentials:()=>assert.fail('live fallback')}
  const tool=make({...base,brokerPaperAccount:async()=>({trade:{orderDetail:change,todayOrders:change,historyOrders:change}})})
  for(const scope of ['detail','history','today']) await assert.rejects(()=>tool({scope,orderId:'B'}),/账户模式已变更/)
  await assert.rejects(()=>make({...base,brokerPaperAccount:async()=>null})({}),/模拟账户不可用/)
  const read=make({...base,brokerPaperAccount:async()=>({trade:{todayOrders:async()=>[],historyOrders:async()=>[]}})})
  await read({scope:'today',symbol:'700.HK'});await read({scope:'history'});assert.equal(sync,0)
  await read({scope:'today'});assert.equal(sync,1)
})

s.test('paper credential change drops all read results before journal synchronization', async () => {
  const creds = { appKey:'a', appSecret:'b', accessToken:'c' }
  const read = async () => []
  const tool = make({ modeOf:()=> 'broker-paper', currentPaperRef:async ()=>'b'.repeat(64),
    brokerPaperAccount: async () => ({creds,trade:{orderDetail:read,todayOrders:read,historyOrders:read}}),
    syncLiveIntents:()=>assert.fail('must not sync') })
  for (const scope of ['today','history','detail']) await assert.rejects(tool({scope,orderId:'1'}), /模拟凭证已变更/)
})

await s.run()
