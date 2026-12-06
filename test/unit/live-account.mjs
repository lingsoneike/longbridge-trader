import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createLiveAccountReader } from '../../lib/live-account.js'

const s = suite('live-account')
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null)
const settings = { quoteTimeoutMs: 5000, cliPath: 'fake-longbridge' }
const withTimeout = (promise) => promise

function reader(overrides = {}) {
  return createLiveAccountReader({
    settings,
    cliPositions: () => [],
    cliAssets: () => ({}),
    brokerPaperAccount: async () => ({ trade: {} }),
    readTradePositions: async () => [],
    withTimeout,
    num,
    ...overrides,
  })
}

s.test('paper mode reads no broker book', async () => {
  const { liveAccount, brokerTrade } = await reader()('paper')
  assert.deepEqual(liveAccount, { positions: [], cash: [], totals: [], note: null, managed: false })
  assert.equal(brokerTrade, null)
})

s.test('broker-paper maps balances and positions sequentially', async () => {
  const trade = {
    accountBalance: async () => [{ currency: 'HKD', totalCash: '1000', buyPower: '800', netAssets: '900' }],
  }
  const read = reader({
    brokerPaperAccount: async () => ({ trade }),
    readTradePositions: async () => [{ symbol: '700.HK', quantity: 100 }],
  })
  const { liveAccount, brokerTrade } = await read('broker-paper')
  assert.equal(liveAccount.managed, true)
  assert.deepEqual(liveAccount.cash, [{ currency: 'HKD', amount: 1000, cash: 1000, buyPower: 800, netAssets: 900 }])
  assert.deepEqual(liveAccount.positions, [{ symbol: '700.HK', quantity: 100 }])
  assert.equal(liveAccount.note, null)
  assert.equal(brokerTrade, trade)
})

s.test('broker-paper failures append notes instead of blanking the book', async () => {
  const trade = { accountBalance: async () => { throw new Error('balance down') } }
  const read = reader({
    brokerPaperAccount: async () => ({ trade }),
    readTradePositions: async () => { throw new Error('positions down') },
  })
  const { liveAccount } = await read('broker-paper')
  assert.equal(liveAccount.note, '长桥模拟余额读取失败：balance down；长桥模拟持仓读取失败：positions down')
})

s.test('a broker-paper account failure keeps the trade null', async () => {
  const read = reader({ brokerPaperAccount: async () => { throw new Error('no token') } })
  const { liveAccount, brokerTrade } = await read('broker-paper')
  assert.equal(liveAccount.note, '长桥模拟账户读取失败：no token')
  assert.equal(brokerTrade, null)
})

s.test('live CLI mode maps assets and positions', async () => {
  const read = reader({
    cliPositions: () => [{ symbol: '9988.HK', quantity: 10 }],
    cliAssets: () => ({ HKD: { netAssets: 500, cash: 400, buyPower: 300 } }),
  })
  const { liveAccount } = await read('live', { cli: true })
  assert.equal(liveAccount.managed, true)
  assert.deepEqual(liveAccount.cash, [{ currency: 'HKD', netAssets: 500, cash: 400, buyPower: 300 }])
  assert.deepEqual(liveAccount.positions, [{ symbol: '9988.HK', quantity: 10 }])
})

s.test('live without CLI explains the missing path and keeps the first note', async () => {
  const read = reader({ cliPositions: () => { throw new Error('boom') } })
  const missing = await read('live', { cli: false })
  assert.equal(missing.liveAccount.note, '实盘持仓需要长桥 CLI 或 OpenAPI 交易权限；当前两者都不就绪。')

  const failing = await read('live', { cli: true })
  assert.equal(failing.liveAccount.note, '读 CLI 持仓失败：boom')
  assert.equal(failing.liveAccount.managed, true)
})

s.test('live OpenAPI balances and positions use the same trade without mixing in a CLI account', async () => {
  const trade = { accountBalance: async () => [] }
  const read = reader({
    cliPositions: () => assert.fail('must not use CLI'),
    cliAssets: () => assert.fail('must not use CLI'),
    readTradePositions: async (context, label) => {
      assert.equal(context, trade)
      assert.equal(label, '实盘')
      return [{ symbol: '700.HK', quantity: 1 }]
    },
  })
  const result = await read('live', { credentials: true, cli: true, trade: () => trade })
  assert.equal(result.brokerTrade, trade)
  assert.equal(result.liveAccount.note, null)
  assert.deepEqual(result.liveAccount.positions, [{ symbol: '700.HK', quantity: 1 }])
})

await s.run()
