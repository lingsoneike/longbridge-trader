// White-box suite for lib/costs.js — per-market fee schedule and slippage.
// Pure arithmetic: no network, no temp files, no clock.
import assert from 'node:assert/strict'
import { COST_VERSION, KNOWN_MARKETS, estimateFees, estimateCommission, applySlippage, marketKey } from '../../lib/costs.js'
import { suite } from './_harness.mjs'

const s = suite('costs')

const codes = (fees) => fees.lines.map((line) => line.code)
const lineAmount = (fees, code) => fees.lines.find((line) => line.code === code)?.amount

s.test('COST_VERSION 与空输入', () => {
  assert.equal(COST_VERSION, '2025.1')
  const empty = { total: 0, commission: 0, taxes: 0, lines: [] }
  // A missing market is not "no fees", it is "no schedule" — refused below.
  assert.throws(() => estimateFees(), { code: 'UNKNOWN_MARKET' })
  assert.throws(() => estimateFees({}), { code: 'UNKNOWN_MARKET' })
  assert.deepEqual(estimateFees({ market: 'HK' }), empty)
  assert.deepEqual(estimateFees({ market: 'HK', side: 'BUY', quantity: 100, price: 0 }), empty)
  assert.deepEqual(estimateFees({ market: 'HK', side: 'BUY', quantity: 0, price: 100 }), empty)
  assert.deepEqual(estimateFees({ market: 'HK', side: 'BUY', quantity: -100, price: -10 }), empty)
  assert.deepEqual(estimateFees({ market: 'HK', side: 'BUY', quantity: 'abc', price: 100 }), empty)
})

s.test('港股买入：印花税 + 交易所费 + 征费 + 结算费逐项核对', () => {
  const fees = estimateFees({ market: 'HK', side: 'BUY', quantity: 100, price: 100 })
  assert.deepEqual(fees, {
    total: 15.85,
    commission: 3,
    taxes: 12.85,
    lines: [
      { code: 'COMMISSION', label: '佣金', amount: 3 },
      { code: 'STAMP', label: '印花税', amount: 10 },
      { code: 'HKEX', label: '交易费', amount: 0.56 },
      { code: 'SFC', label: '交易征费', amount: 0.27 },
      { code: 'AFRC', label: '会计及财务汇报局征费', amount: 0.02 },
      { code: 'CCASS', label: '结算费', amount: 2 },
    ],
  })
})

s.test('港股卖出：小额时各项最低收费生效', () => {
  const fees = estimateFees({ market: 'HK', side: 'SELL', quantity: 1, price: 1000 })
  assert.equal(fees.total, 6.09)
  assert.equal(fees.commission, 3) // 最低 3
  assert.equal(lineAmount(fees, 'STAMP'), 1) // 1000 * 0.1%，向上取整
  assert.equal(lineAmount(fees, 'HKEX'), 0.06) // 1000 * 0.00565%
  assert.equal(lineAmount(fees, 'SFC'), 0.03)
  assert.equal(lineAmount(fees, 'AFRC'), undefined) // 0.0015 四舍五入到 0，零值不列示
  assert.equal(lineAmount(fees, 'CCASS'), 2) // 最低 2
})

s.test('港股印花税向上取整到整元', () => {
  // 10100 * 0.1% = 10.1 → 11 元。
  const fees = estimateFees({ market: 'HK', side: 'BUY', quantity: 101, price: 100 })
  assert.equal(lineAmount(fees, 'STAMP'), 11)
})

s.test('港股结算费上下限：[2, 100]', () => {
  const small = estimateFees({ market: 'HK', side: 'BUY', quantity: 1, price: 10 }) // 名义 10
  assert.equal(lineAmount(small, 'CCASS'), 2)
  const huge = estimateFees({ market: 'HK', side: 'BUY', quantity: 100_000, price: 100 }) // 名义 1e7
  assert.equal(lineAmount(huge, 'CCASS'), 100)
})

s.test('港股佣金按 0.03% 与最低 3 元', () => {
  // 100000 * 0.03% = 30。
  assert.equal(estimateCommission(100_000, 'HK'), 30)
  assert.equal(estimateCommission(1000, 'HK'), 3)
  assert.equal(estimateCommission(10_000, 'HK'), 3)
})

s.test('美股卖出含 SEC/TAF，买入只有佣金', () => {
  const sell = estimateFees({ market: 'US', side: 'SELL', quantity: 100, price: 200 })
  assert.deepEqual(sell.lines.map((line) => line.code), ['COMMISSION', 'SEC', 'TAF'])
  assert.equal(sell.total, 10.58)
  assert.equal(sell.commission, 10) // 20000 * 0.05%
  assert.equal(lineAmount(sell, 'SEC'), 0.56) // 20000 * 0.00278%
  assert.equal(lineAmount(sell, 'TAF'), 0.02) // 100 股 * 0.000166

  const buy = estimateFees({ market: 'US', side: 'BUY', quantity: 100, price: 200 })
  assert.deepEqual(buy.lines.map((line) => line.code), ['COMMISSION'])
  assert.equal(buy.total, 10)
  assert.equal(buy.taxes, 0)
})

s.test('美股 TAF 封顶 8.3，佣金最低 1', () => {
  const fees = estimateFees({ market: 'US', side: 'SELL', quantity: 100_000, price: 1 })
  assert.equal(lineAmount(fees, 'TAF'), 8.3) // 100000 * 0.000166 = 16.6 → 8.3
  const tiny = estimateFees({ market: 'US', side: 'BUY', quantity: 1, price: 10 }) // 名义 10
  assert.equal(tiny.commission, 1) // 0.005 低于最低 1
})

s.test('A 股：过户费双向、印花税仅卖出', () => {
  const sell = estimateFees({ market: 'CN', side: 'SELL', quantity: 100, price: 10 })
  assert.deepEqual(sell.lines.map((line) => line.code), ['COMMISSION', 'TRANSFER', 'STAMP'])
  assert.equal(sell.total, 5.51)
  assert.equal(sell.commission, 5) // 最低 5
  assert.equal(lineAmount(sell, 'TRANSFER'), 0.01) // 1000 * 0.001%
  assert.equal(lineAmount(sell, 'STAMP'), 0.5) // 1000 * 0.05%

  const buy = estimateFees({ market: 'CN', side: 'BUY', quantity: 100, price: 10 })
  assert.deepEqual(buy.lines.map((line) => line.code), ['COMMISSION', 'TRANSFER'])
  assert.equal(buy.total, 5.01)
})

s.test('市场别名归一化：HKD/USD/SH/SZ/CNH 与小写', () => {
  assert.equal(estimateCommission(100_000, 'HKD'), 30)
  assert.equal(estimateCommission(100_000, ' hk '), 30)
  assert.equal(estimateCommission(10_000, 'USD'), 5) // 10000 * 0.05%
  assert.equal(estimateCommission(5000, 'CN'), 5)
  assert.equal(estimateCommission(5000, 'SH'), 5)
  assert.equal(estimateCommission(5000, 'SZ'), 5)
  assert.equal(estimateCommission(5000, 'CNH'), 5)
})

s.test('未知市场直接拒绝，不再按港股兜底（fail-closed）', () => {
  // Falling back to the HK schedule charged a JP trade HK stamp duty and no
  // Japanese tax, and the number flowed into paper P/L and backtests.
  assert.equal(marketKey('JP'), null)
  assert.equal(marketKey('  '), null)
  assert.equal(marketKey('HKD'), 'HK')
  assert.throws(() => estimateFees({ market: 'JP', side: 'BUY', quantity: 100, price: 100 }), (error) => {
    assert.match(error.message, /^\[UNKNOWN_MARKET\]/)
    assert.match(error.message, /HK \/ US \/ CN/)
    return true
  })
  assert.throws(() => estimateCommission(100_000, 'JP'), { code: 'UNKNOWN_MARKET' })
})

s.test('零名义金额直接返回全零（即使 side 非法）', () => {
  assert.deepEqual(estimateFees({ market: 'US', side: 'SELL' }), { total: 0, commission: 0, taxes: 0, lines: [] })
  assert.deepEqual(estimateFees({ market: 'CN', quantity: 0, price: 0 }), { total: 0, commission: 0, taxes: 0, lines: [] })
  assert.equal(estimateCommission(0, 'HK'), 0)
  assert.equal(estimateCommission('abc', 'HK'), 0)
})

s.test('applySlippage：买入上浮、卖出下调、默认 5bp', () => {
  assert.equal(applySlippage(100, { side: 'BUY', bps: 5 }), 100.05)
  assert.equal(applySlippage(100, { side: 'SELL', bps: 5 }), 99.95)
  assert.equal(applySlippage(100, { side: 'buy' }), 100.05)
  assert.equal(applySlippage(100, { side: 'sell', bps: 10 }), 99.9)
  assert.equal(applySlippage(100, { side: 'BUY', bps: 100 }), 101)
})

s.test('applySlippage：零价、负 bps、未知价格的边界', () => {
  assert.equal(applySlippage(0, { side: 'BUY' }), 0)
  assert.equal(applySlippage(-5, { side: 'SELL' }), -5) // 非正价格原样返回
  assert.equal(applySlippage(100, { side: 'SELL', bps: -5 }), 100) // 负滑点被夹到 0
  assert.equal(applySlippage(100, { side: 'SELL', bps: 0 }), 100)
  assert.equal(applySlippage(100, { side: 'BUY', bps: 'abc' }), 100)
  // 未传 side 走买方分支。
  assert.equal(applySlippage(100, { bps: 5 }), 100.05)
  // NaN 价格原样返回 NaN（低危：调用方需自行拦）。
  assert.equal(Number.isNaN(applySlippage(NaN)), true)
  assert.equal(Number.isNaN(applySlippage('abc')), true)
})

await s.run()
