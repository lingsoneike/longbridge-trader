// Black-box contract for the blocking broker-exposure gate.
//
// The fake broker reports 10,000 shares of 700.HK (3.8M HKD at cost) while the
// paper pool budget is 2.32M HKD, so any new buy is over budget. With
// `brokerExposureGate: 'block'` the proposal must be refused before a ticket is
// created; with the default (`warn`) it would only report.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'

const broker = installFakeBroker()
// 10,000 shares at cost 380 = 3.8M HKD, above the 2.32M total pool budget.
broker.state.positions[0].quantity = '10000'
broker.state.positions[0].availableQuantity = '10000'
const liveCreds = join(home(), 'live.json')
const paperCreds = join(home(), 'paper.json')
writeFileSync(liveCreds, JSON.stringify({ appKey: 'live-key', appSecret: 'live-secret', accessToken: fakeToken('live') }))
writeFileSync(paperCreds, JSON.stringify({ appKey: 'paper-key', appSecret: 'paper-secret', accessToken: fakeToken('paper') }))

const s = suite('blackbox-exposure')
const app = await boot({
  mode: 'live',
  credentialsFile: liveCreds,
  paperCredentialsFile: paperCreds,
  allowedMarkets: ['HK', 'US'],
  publicQuotes: false,
  verifyEvidence: false,
  useCli: true,
  cliPath: 'fake-longbridge',
  brokerExposureGate: 'block',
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

s.test('a live buy over the broker exposure budget is refused before ticketing', async () => {
  // The snapshot runs the startup reconciliation that arms the reconcile gate.
  const snapshot = await app.call('/api/longbridge-trader/snapshot')
  assert.equal(snapshot.status, 200)
  await action({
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
  await invoke('lb_evidence', {
    action: 'add',
    symbol: '700.HK',
    url: 'https://www1.hkexnews.hk/listedco/listconews/sehk/2026/1126/2026112600002.pdf',
    title: '700.HK 公告：敞口闸黑盒来源',
    kind: 'filing',
  })
  const refused = await invoke('lb_propose', {
    role: 'short',
    pipeline: 'PL000001',
    symbol: '700.HK',
    side: 'buy',
    quantity: 100,
    orderType: 'LO',
    price: 410,
    thesis: '券商已持有 12 万市值，池预算 4 万，这笔买不该放行。',
    confidence: 0.8,
  }).catch((error) => error.message)
  assert.match(String(refused), /EXPOSURE_OVER_BUDGET/)
  assert.match(String(refused), /超预算|超出池预算/)
})

s.test('the exposure block does not stop a sell', async () => {
  const sell = await invoke('lb_propose', {
    role: 'short',
    pipeline: 'PL000001',
    symbol: '700.HK',
    side: 'sell',
    quantity: 100,
    orderType: 'LO',
    price: 410,
    thesis: '减仓不受买入敞口闸影响。',
    confidence: 0.8,
  }).catch((error) => error.message)
  assert.match(String(sell), /T\d+/, `sell refused: ${sell}`)
})

await s.run()
await app.stop()
await app.close()
broker.restore()
cleanup()
