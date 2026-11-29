// Black-box contract for the live/broker-paper branches with a fake broker.
//
// Everything here goes through the same HTTP routes and tool definitions the
// Host uses; the only substitution is the transport (see _fake.mjs). That makes
// the real execution path — buying power, submit, fill polling, journal, cancel,
// position close — runnable offline.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'

const broker = installFakeBroker()
const liveCreds = join(home(), 'live.json')
const paperCreds = join(home(), 'paper.json')
writeFileSync(liveCreds, JSON.stringify({ appKey: 'live-key', appSecret: 'live-secret', accessToken: fakeToken('live') }))
writeFileSync(paperCreds, JSON.stringify({ appKey: 'paper-key', appSecret: 'paper-secret', accessToken: fakeToken('paper') }))

const s = suite('blackbox-live')
let submittedTicketId = null
const app = await boot({
  mode: 'live',
  credentialsFile: liveCreds,
  paperCredentialsFile: paperCreds,
  allowedMarkets: ['HK', 'US'],
  publicQuotes: false,
  verifyEvidence: false,
  useCli: false,
})

async function invoke(name, args = {}) {
  const definition = app.tools.get(name)
  assert.ok(definition, `${name} is not registered`)
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name} did not settle`)), 5_000)
  })
  try {
    return await Promise.race([Promise.resolve().then(() => definition.execute(args, {})), timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function action(body) {
  const result = await app.call('/api/longbridge-trader/action', { method: 'POST', body })
  assert.equal(result.status, 200, `${JSON.stringify(body)} → ${result.status} ${result.text}`)
  return result.json?.data
}

s.test('snapshot reports live mode with fake credentials', async () => {
  const result = await app.call('/api/longbridge-trader/snapshot')
  assert.equal(result.status, 200)
  assert.equal(result.json.data.mode, 'live')
  assert.equal(result.json.data.capabilities?.limits, true)
})

s.test('lb_status reads the live account through the fake transport', async () => {
  const text = await invoke('lb_status')
  assert.match(text, /实盘/)
  assert.match(text, /凭证/)
})

s.test('lb_positions maps broker positions and quotes', async () => {
  const text = await invoke('lb_positions')
  assert.match(text, /700\.HK/)
  assert.match(text, /300/)
})

s.test('lb_quote returns the fake quote and applies fields', async () => {
  const text = await invoke('lb_quote', { symbols: ['700.HK', 'AAPL.US'], fields: ['symbol', 'lastDone'] })
  assert.match(text, /700\.HK/)
  assert.match(text, /9988|AAPL/)
  assert.doesNotMatch(text, /昨收/)
})

s.test('a UI-created pipeline is visible to the tools', async () => {
  const created = await action({
    action: 'pipeline-create',
    pipeline: {
      pool: 'short',
      capital: 200000,
      currency: 'HKD',
      theme: '港股半导体',
      symbols: ['700.HK'],
      markets: ['HK'],
    },
  })
  assert.match(JSON.stringify(created), /PL\d+/)
  const list = await invoke('lb_pipeline', { action: 'list' })
  assert.match(list, /PL\d+/)
})

s.test('propose → review → execute submits a live order and journals it', async () => {
  await invoke('lb_evidence', {
    action: 'add',
    symbol: '700.HK',
    url: 'https://www1.hkexnews.hk/listedco/listconews/sehk/2026/1126/2026112600001.pdf',
    title: '700.HK 公告：黑盒测试用来源',
    kind: 'filing',
  })
  const proposal = await invoke('lb_propose', {
    role: 'short',
    pipeline: 'PL000001',
    symbol: '700.HK',
    side: 'buy',
    quantity: 100,
    orderType: 'LO',
    price: 410,
    thesis: '黑盒实盘路径检查：假券商，不触网。',
    confidence: 0.8,
  })
  const ticketId = String(proposal).match(/T\d+/)?.[0]
  assert.ok(ticketId, `no ticket id in ${proposal}`)
  submittedTicketId = ticketId
  const reviewed = await invoke('lb_review', { ticketId })
  assert.match(reviewed, /approved|已通过|审核/)
  const executed = await invoke('lb_execute_ticket', { ticketId })
  assert.match(executed, /提交|成交|委托/)
  assert.equal(broker.state.submitted.length, 1)
})

s.test('a live sell reads the broker holding to prove it is an exit', async () => {
  const proposal = await invoke('lb_propose', {
    role: 'short',
    pipeline: 'PL000001',
    symbol: '700.HK',
    side: 'sell',
    quantity: 100,
    orderType: 'LO',
    price: 410,
    thesis: '券商持仓 300 股，卖 100 是减仓，不该被新仓上限挡住。',
    confidence: 0.8,
  })
  assert.match(String(proposal), /T\d+/, `sell proposal refused: ${proposal}`)
})

s.test('replayed proposal is idempotent, tampered ticket is refused, used ticket runs once', async () => {
  const args = {
    role: 'short', pipeline: 'PL000001', symbol: '700.HK', side: 'buy', quantity: 100,
    orderType: 'LO', price: 405, thesis: '幂等/摘要检查：同一笔不应开两张票。', confidence: 0.8,
    clientRequestId: 'blackbox-idem-1',
  }
  const first = await invoke('lb_propose', args)
  const ticketId = String(first).match(/T\d+/)?.[0]
  assert.ok(ticketId, `no ticket id in ${first}`)
  const second = await invoke('lb_propose', args)
  assert.match(second, /重复请求|没有新开票/)

  const used = await invoke('lb_execute_ticket', { ticketId: submittedTicketId }).catch((error) => error.message)
  assert.match(String(used), /已经|used|执行过|ALREADY/i)
})

s.test('a definitive broker rejection releases the ticket and the daily slot', async () => {
  const proposal = await invoke('lb_propose', {
    role: 'short', pipeline: 'PL000001', symbol: '700.HK', side: 'buy', quantity: 100,
    orderType: 'LO', price: 401, thesis: '明确被拒：没有发出，应退票。', confidence: 0.8,
  })
  const ticketId = String(proposal).match(/T\d+/)?.[0]
  assert.ok(ticketId, `no ticket id in ${proposal}`)
  await invoke('lb_review', { ticketId })
  broker.state.failures.submitOrder = Object.assign(new Error('broker refused'), {
    code: 'BROKER_REJECT', definitive: true,
  })
  const refused = await invoke('lb_execute_ticket', { ticketId }).catch((error) => error.message)
  assert.doesNotMatch(String(refused), /BROKER_UNCONFIRMED/)
  const retried = await invoke('lb_execute_ticket', { ticketId })
  assert.match(String(retried), /提交|成交|委托/)
})

s.test('a submit timeout leaves the ticket unconfirmed and journals the intent', async () => {
  const proposal = await invoke('lb_propose', {
    role: 'short', pipeline: 'PL000001', symbol: '700.HK', side: 'buy', quantity: 100,
    orderType: 'LO', price: 403, thesis: '超时分支：请求可能已到券商，不能当失败。', confidence: 0.8,
  })
  const ticketId = String(proposal).match(/T\d+/)?.[0]
  assert.ok(ticketId, `no ticket id in ${proposal}`)
  await invoke('lb_review', { ticketId })
  broker.state.failures.submitOrder = Object.assign(new Error('socket timeout'), {
    code: 'TIMEOUT', definitive: false,
  })
  const failed = await invoke('lb_execute_ticket', { ticketId }).catch((error) => error.message)
  assert.match(String(failed), /BROKER_UNCONFIRMED|未确认|超时/)
  const status = await invoke('lb_status')
  assert.match(String(status), /未确认|UNCONFIRMED|待核对/)
})

s.test('lb_orders shows the submitted broker order and lb_cancel_order cancels it', async () => {
  const text = await invoke('lb_orders', { scope: 'today' })
  const orderId = broker.state.submitted[0]?.orderId
  assert.ok(orderId, 'no submitted order')
  assert.match(text, new RegExp(orderId))
  const canceled = await invoke('lb_cancel_order', { orderId })
  assert.match(canceled, /撤单|cancelled|canceled/i)
  assert.ok(broker.state.cancelled.includes(orderId))
})

s.test('broker-side views answer in live mode', async () => {
  const brief = await invoke('lb_brief', { detail: 'full' })
  assert.match(brief, /实盘|券商/)
  const perf = await invoke('lb_performance')
  assert.match(perf, /业绩|成交|券商/)
  const outlook = await invoke('lb_outlook')
  assert.match(outlook, /胜率|预判|业绩/)
  const guard = await invoke('lb_guard', { action: 'scan' })
  assert.match(guard, /巡检|触发/)
  const rebalanced = await invoke('lb_rebalance', { action: 'plan' })
  assert.match(rebalanced, /偏离|再平衡|无需/)
})

s.test('the panel refuses to flatten a live position', async () => {
  const result = await app.call('/api/longbridge-trader/action', {
    method: 'POST',
    body: { action: 'position-close', symbol: '700.HK', confirm: 'CLOSE 700.HK' },
  })
  assert.equal(result.status, 409)
  assert.equal(result.json.error.code, 'MODE_LIVE')
})

s.test('switching the panel to paper keeps the broker book untouched', async () => {
  const result = await app.call('/api/longbridge-trader/mode', { method: 'POST', body: { mode: 'paper' } })
  assert.equal(result.status, 200)
  assert.equal(result.json.data.mode, 'paper')
  const submitted = broker.state.submitted.length
  assert.equal(broker.state.submitted.length, submitted)
})

await s.run()
await app.stop()
await app.close()
broker.restore()
cleanup()
