// White-box suite for lib/risk.js — order validation gates and error codes.
//
// validateOrder takes an explicit `session` and `now`, so these checks never
// depend on the real clock or on the host time zone.
import assert from 'node:assert/strict'
import {
  MARKETS,
  MAX_PRICE,
  DUPLICATE_WINDOW_MS,
  MARKET_NOTIONAL_BUFFER,
  fingerprintOf,
  marketOf,
  currencyOfSymbol,
  normalizeSide,
  normalizeOrderType,
  limitFor,
  checkSymbol,
  checkTickSize,
  checkBoardLot,
  validateOrder,
  describeOrder,
} from '../../lib/risk.js'
import { suite } from './_harness.mjs'

const s = suite('risk')

// 2026-11-27 10:00 HKT (Friday). validateOrder only sees this via `session`.
const NOW = Date.UTC(2026, 10, 27, 2, 0, 0)
const SESSION_OPEN = { open: true, date: '2026-11-27', time: '10:00', reason: null }
const SESSION_CLOSED = { open: false, date: '2026-11-27', time: '12:00', reason: '周末休市' }

const CONFIG = {
  allowedMarkets: ['HK', 'US'],
  maxOrderNotional: 100_000,
  maxDailyOrders: 10,
  maxDailyNotional: 300_000,
  allowOffHoursOrders: false,
  boardLots: {},
}

const context = (over = {}) => ({
  config: CONFIG,
  mode: 'paper',
  dailyCount: 0,
  session: SESSION_OPEN,
  quote: { lastDone: 10, lotSize: 100 },
  now: NOW,
  ...over,
})

const rejectWith = (input, ctx, code) => {
  const result = validateOrder(input, ctx)
  // 部分早退分支（BAD_SYMBOL 等）只返回 {code,message}，不显式带 ok:false。
  assert.notEqual(result.ok, true, `expected ${code}`)
  assert.equal(result.code, code)
  assert.equal(typeof result.message, 'string')
  assert.ok(result.message.length > 0)
  return result
}

const hkBuy = (over = {}) => ({ symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 10, ...over })

s.test('MARKETS 常量与限额常量', () => {
  assert.equal(MARKETS.HK.currency, 'HKD')
  assert.equal(MARKETS.US.currency, 'USD')
  assert.equal(MARKETS.CN.currency, 'CNH')
  assert.equal(MAX_PRICE, 1_000_000)
  assert.equal(DUPLICATE_WINDOW_MS, 60_000)
  assert.equal(MARKET_NOTIONAL_BUFFER, 1.05)
})

s.test('fingerprintOf 由关键字段拼接，空价格留空位', () => {
  assert.equal(
    fingerprintOf({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 10 }),
    '700.HK|Buy|100|LO|10',
  )
  assert.equal(
    fingerprintOf({ symbol: 'AAPL.US', side: 'Sell', quantity: 5, orderType: 'MO', price: null }),
    'AAPL.US|Sell|5|MO|',
  )
})

s.test('marketOf 识别 HK/US/SH/SZ 后缀', () => {
  assert.equal(marketOf('700.HK'), 'HK')
  assert.equal(marketOf('aapl.us'), 'US')
  assert.equal(marketOf('600519.SH'), 'CN')
  assert.equal(marketOf('000001.SZ'), 'CN')
  assert.equal(marketOf('700'), null)
  assert.equal(marketOf(null), null)
})

s.test('currencyOfSymbol 按市场给币种，未知回落到 HKD', () => {
  assert.equal(currencyOfSymbol('700.HK'), 'HKD')
  assert.equal(currencyOfSymbol('AAPL.US'), 'USD')
  assert.equal(currencyOfSymbol('600519.SH'), 'CNH')
  assert.equal(currencyOfSymbol('???'), 'HKD')
})

s.test('normalizeSide 接受英文、单字母与中文', () => {
  assert.equal(normalizeSide('buy'), 'Buy')
  assert.equal(normalizeSide('B'), 'Buy')
  assert.equal(normalizeSide('  BUY '), 'Buy')
  assert.equal(normalizeSide('买入'), 'Buy')
  assert.equal(normalizeSide('sell'), 'Sell')
  assert.equal(normalizeSide('s'), 'Sell')
  assert.equal(normalizeSide('卖出'), 'Sell')
  assert.equal(normalizeSide('hold'), null)
  assert.equal(normalizeSide(''), null)
  assert.equal(normalizeSide(undefined), null)
})

s.test('normalizeOrderType 只放行 LO/MO', () => {
  assert.equal(normalizeOrderType('lo'), 'LO')
  assert.equal(normalizeOrderType('限价'), 'LO')
  assert.equal(normalizeOrderType(undefined), 'LO')
  assert.equal(normalizeOrderType('mo'), 'MO')
  assert.equal(normalizeOrderType('市价'), 'MO')
  assert.equal(normalizeOrderType('ELO'), null)
  assert.equal(normalizeOrderType('条件单'), null)
  // 纯空格字符串不会触发默认值（`value || 'LO'` 先看真假值）。
  assert.equal(normalizeOrderType('   '), null)
})

s.test('limitFor 单值与逐币种表', () => {
  assert.equal(limitFor(100, 'HKD'), 100)
  assert.equal(limitFor('250', 'HKD'), 250)
  assert.equal(limitFor(0, 'HKD'), 0) // 0 是合法上限：全部拒绝
  assert.equal(limitFor({ HKD: 500 }, 'HKD'), 500)
  assert.equal(limitFor({ USD: 5, default: 70 }, 'HKD'), 70)
  assert.equal(limitFor({ USD: 5, DEFAULT: 70 }, 'HKD'), 70)
  assert.equal(limitFor({ HKD: null, default: 9 }, 'HKD'), 9)
})

s.test('limitFor 无法解析时返回 null（调用方必须拒绝）', () => {
  assert.equal(limitFor(null, 'HKD'), null)
  assert.equal(limitFor(undefined, 'HKD'), null)
  assert.equal(limitFor('', 'HKD'), null)
  assert.equal(limitFor(-1, 'HKD'), null)
  assert.equal(limitFor(NaN, 'HKD'), null)
  assert.equal(limitFor('abc', 'HKD'), null)
  assert.equal(limitFor({}, 'HKD'), null)
  assert.equal(limitFor({ USD: 5 }, 'HKD'), null)
  assert.equal(limitFor({ default: 'abc' }, 'HKD'), null)
  assert.equal(limitFor(true, 'HKD'), null)
  // 纯空格是"没配置"，不是"上限 0（全部拒绝）"。
  assert.equal(limitFor('   ', 'HKD'), null)
})

s.test('checkSymbol 合法代码归一化', () => {
  assert.deepEqual(checkSymbol('700.hk', ['HK']), { ok: true, symbol: '700.HK', market: 'HK' })
  assert.deepEqual(checkSymbol(' aapl.us ', ['US']), { ok: true, symbol: 'AAPL.US', market: 'US' })
  assert.deepEqual(checkSymbol('600519.SH', ['CN']), { ok: true, symbol: '600519.SH', market: 'CN' })
  assert.deepEqual(checkSymbol('000001.SZ', ['CN']), { ok: true, symbol: '000001.SZ', market: 'CN' })
})

s.test('checkSymbol 格式错误与市场不允许', () => {
  assert.equal(checkSymbol('700', ['HK']).code, 'BAD_SYMBOL')
  assert.equal(checkSymbol('', ['HK']).code, 'BAD_SYMBOL')
  assert.equal(checkSymbol('700.HK!', ['HK']).code, 'BAD_SYMBOL')
  assert.equal(checkSymbol('AAAAAAAAAAAAAAAAAAAAA.HK', ['HK']).code, 'BAD_SYMBOL') // 21 位
  assert.equal(checkSymbol('700.HK').ok, true) // 默认允许 HK/US
  assert.equal(checkSymbol('AAPL.US').ok, true)
  assert.equal(checkSymbol('600519.SH').code, 'MARKET_NOT_ALLOWED') // 默认不含 CN
  assert.equal(checkSymbol('AAPL.US', ['HK']).code, 'MARKET_NOT_ALLOWED')
})

s.test('checkTickSize 合法与非法跳价', () => {
  assert.equal(checkTickSize(10, 'HK'), null)
  assert.equal(checkTickSize(10.02, 'HK'), null)
  assert.equal(checkTickSize(1.23, 'US'), null)
  assert.equal(checkTickSize(10.03, 'HK').code, 'BAD_TICK')
  assert.equal(checkTickSize(10.03, 'HK').message.includes('0.02'), true)
  assert.equal(checkTickSize(1.234, 'US').code, 'BAD_TICK')
  assert.equal(checkTickSize(0, 'HK'), null) // tick 无法确定时不做判断
})

s.test('checkBoardLot 整手与零股', () => {
  assert.equal(checkBoardLot(500, 100), null)
  assert.equal(checkBoardLot(100, 100), null)
  assert.equal(checkBoardLot(150, 100).code, 'BAD_LOT')
  assert.equal(checkBoardLot(150, 100).message.includes('100 或 200'), true)
  // lot <= 1 或非法 lot 表示"无需校验"。
  assert.equal(checkBoardLot(7, 1), null)
  assert.equal(checkBoardLot(7, 0), null)
  assert.equal(checkBoardLot(7, 2.5), null)
  assert.equal(checkBoardLot(7, NaN), null)
})

s.test('validateOrder 正常路径：港股限价买入返回完整订单', () => {
  const result = validateOrder(hkBuy(), context())
  assert.equal(result.ok, true)
  assert.deepEqual(result.order, {
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 10,
    market: 'HK',
    currency: 'HKD',
    lotSize: 100,
    notional: 1000,
    fingerprint: '700.HK|Buy|100|LO|10',
    session: { date: '2026-11-27', time: '10:00', open: true },
  })
})

s.test('validateOrder 正常路径：美股市价单按最新价上浮 5% 估算名义金额', () => {
  const result = validateOrder(
    { symbol: 'AAPL.US', side: 'buy', quantity: 3, orderType: 'MO' },
    context({ quote: { lastDone: 200 } }),
  )
  assert.equal(result.ok, true)
  assert.equal(result.order.orderType, 'MO')
  assert.equal(result.order.price, null)
  assert.equal(result.order.lotSize, 1)
  assert.equal(result.order.notional, 200 * 3 * 1.05)
  assert.equal(result.order.fingerprint, 'AAPL.US|Buy|3|MO|')
})

s.test('validateOrder 卖出参考价取限价与最新价的较低者', () => {
  const sell = validateOrder(
    { symbol: '700.HK', side: 'sell', quantity: 100, orderType: 'LO', price: 20 },
    context(),
  )
  assert.equal(sell.ok, true)
  assert.equal(sell.order.notional, 1000) // min(20, 10) * 100
  // 买入相反：取较高者，避免按较低价低估占用的现金。
  const buy = validateOrder(hkBuy({ price: 20 }), context())
  assert.equal(buy.ok, true)
  assert.equal(buy.order.notional, 2000) // max(20, 10) * 100
})

s.test('validateOrder 限价单在没有行情时仍可下单（不允许市价单）', () => {
  const limitOrder = validateOrder(hkBuy(), context({ quote: null }))
  assert.equal(limitOrder.ok, true)
  assert.equal(limitOrder.order.notional, 1000)
  assert.equal(limitOrder.order.price, 10)
  rejectWith({ symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'MO' }, context({ quote: null }), 'NO_QUOTE')
  rejectWith(
    { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'MO' },
    context({ quote: { lastDone: 0, lotSize: 100 } }),
    'NO_QUOTE',
  )
})

s.test('validateOrder 拒绝非法 side/symbol/orderType/quantity', () => {
  rejectWith(hkBuy({ side: 'hold' }), context(), 'BAD_SIDE')
  rejectWith(hkBuy({ symbol: '700' }), context(), 'BAD_SYMBOL')
  rejectWith(hkBuy({ symbol: '600519.SH' }), context(), 'MARKET_NOT_ALLOWED')
  rejectWith(hkBuy({ orderType: 'ELO' }), context(), 'BAD_ORDER_TYPE')
  rejectWith(hkBuy({ quantity: 0 }), context(), 'BAD_QUANTITY')
  rejectWith(hkBuy({ quantity: -100 }), context(), 'BAD_QUANTITY')
  rejectWith(hkBuy({ quantity: 1.5 }), context(), 'BAD_QUANTITY')
  rejectWith(hkBuy({ quantity: 'abc' }), context(), 'BAD_QUANTITY')
  rejectWith(hkBuy({ quantity: 100_000_001 }), context(), 'BAD_QUANTITY')
})

s.test('validateOrder 收市时段：市价单拒绝，限价单可挂', () => {
  rejectWith(
    { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'MO' },
    context({ session: SESSION_CLOSED }),
    'MARKET_CLOSED',
  )
  const resting = validateOrder(hkBuy(), context({ session: SESSION_CLOSED }))
  assert.equal(resting.ok, true)
  assert.equal(resting.order.session.open, false)
  // allowOffHoursOrders 才放开市价单。
  const offHours = validateOrder(
    { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'MO' },
    context({ session: SESSION_CLOSED, config: { ...CONFIG, allowOffHoursOrders: true } }),
  )
  assert.equal(offHours.ok, true)
})

s.test('validateOrder 未传 session 时用固定 now 计算时段', () => {
  // 2026-11-27 02:00 UTC = 10:00 HKT，港股开市。
  const open = validateOrder(hkBuy(), context({ session: null, now: NOW }))
  assert.equal(open.ok, true)
  assert.equal(open.order.session.open, true)
  // 同日 20:00 UTC = 次日 04:00 HKT，市价单被拒。
  rejectWith(
    { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'MO', quote: { lastDone: 10 } },
    context({ session: null, now: Date.UTC(2026, 10, 27, 20) }),
    'MARKET_CLOSED',
  )
})

s.test('validateOrder 每手股数：实盘缺 lot 拒绝、纸上盘放行、非整手拒绝', () => {
  const noLotQuote = { lastDone: 10 }
  const liveConfig = { ...CONFIG }
  rejectWith(hkBuy(), context({ mode: 'live', quote: noLotQuote, config: liveConfig }), 'LOT_UNKNOWN')
  // 纸上盘缺 lot 不拦（行情源可能拿不到 lot_size）。
  assert.equal(validateOrder(hkBuy(), context({ quote: noLotQuote })).ok, true)
  // 配置里补上 lot 后实盘可过。
  const configured = validateOrder(
    hkBuy({ confirm: 'abcd' }),
    context({ mode: 'live', quote: noLotQuote, config: { ...CONFIG, boardLots: { '700.HK': 100 } }, confirmNonce: 'ABCD' }),
  )
  assert.equal(configured.ok, true)
  assert.equal(configured.order.lotSize, 100)
  // 非整手。
  rejectWith(hkBuy({ quantity: 150 }), context(), 'BAD_LOT')
})

s.test('validateOrder 价格校验：市价单禁价、限价单必填、上限、跳价、价差带', () => {
  rejectWith(hkBuy({ orderType: 'MO', price: 10 }), context(), 'PRICE_NOT_ALLOWED')
  rejectWith(hkBuy({ price: undefined }), context(), 'PRICE_REQUIRED')
  rejectWith(hkBuy({ price: 0 }), context(), 'PRICE_REQUIRED')
  rejectWith(hkBuy({ price: 'abc' }), context(), 'PRICE_REQUIRED')
  rejectWith(hkBuy({ price: MAX_PRICE + 1 }), context(), 'BAD_PRICE')
  rejectWith(hkBuy({ price: 10.03 }), context(), 'BAD_TICK')
  rejectWith(hkBuy({ price: 101 }), context(), 'BAD_PRICE_BAND') // 高于最新价 10 倍
  rejectWith(hkBuy({ price: 0.5 }), context(), 'BAD_PRICE_BAND') // 低于最新价 1/10
})

s.test('validateOrder 单笔名义金额上限', () => {
  const config = { ...CONFIG, maxOrderNotional: 1000 }
  assert.equal(validateOrder(hkBuy({ quantity: 100 }), context({ config })).ok, true) // 恰好 1000 不超
  rejectWith(hkBuy({ quantity: 200 }), context({ config }), 'NOTIONAL_LIMIT')
  // 逐币种表缺 HKD 时必须拒绝，不能静默不限。
  rejectWith(hkBuy(), context({ config: { ...CONFIG, maxOrderNotional: { USD: 1000 } } }), 'LIMIT_NOT_CONFIGURED')
  // 市价单用 1.05 缓冲：10.5*100=1050 > 1000。
  rejectWith(
    { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'MO' },
    context({ config }),
    'NOTIONAL_LIMIT',
  )
})

s.test('validateOrder 资金池预算只拦买入', () => {
  rejectWith(hkBuy(), context({ poolAvailable: 500 }), 'POOL_BUDGET')
  const sell = validateOrder(hkBuy({ side: 'sell' }), context({ poolAvailable: 0 }))
  assert.equal(sell.ok, true) // 卖出释放额度，不受预算限制
  assert.equal(validateOrder(hkBuy(), context({ poolAvailable: null })).ok, true) // null 表示不检查
  assert.equal(validateOrder(hkBuy(), context({ poolAvailable: 1000 })).ok, true) // 恰好够
})

s.test('validateOrder 每日笔数上限，reduceRisk/unlimited 放行', () => {
  const config = { ...CONFIG, maxDailyOrders: 1 }
  rejectWith(hkBuy(), context({ config, dailyCount: 1 }), 'DAILY_LIMIT')
  // 减仓不计入开仓配额。
  assert.equal(validateOrder(hkBuy({ side: 'sell' }), context({ config, dailyCount: 1, reduceRisk: true })).ok, true)
  // 纸上盘 unlimited 模式绕过金额/笔数/重复检查。
  assert.equal(validateOrder(hkBuy(), context({ config, dailyCount: 99, unlimited: true })).ok, true)
  rejectWith(hkBuy(), context({ config: { ...CONFIG, maxDailyOrders: { USD: 5 } }, dailyCount: 0 }), 'LIMIT_NOT_CONFIGURED')
})

s.test('validateOrder 每日累计金额上限', () => {
  const config = { ...CONFIG, maxDailyNotional: 1000 }
  rejectWith(hkBuy(), context({ config, dailyNotional: 950 }), 'DAILY_NOTIONAL_LIMIT')
  assert.equal(validateOrder(hkBuy(), context({ config, dailyNotional: 0 })).ok, true) // 恰好 1000 不超
  assert.equal(
    validateOrder(hkBuy({ side: 'sell' }), context({ config, dailyNotional: 950, reduceRisk: true })).ok,
    true,
  )
  rejectWith(
    hkBuy(),
    context({ config: { ...CONFIG, maxDailyNotional: { USD: 1000 } } }),
    'LIMIT_NOT_CONFIGURED',
  )
})

s.test('validateOrder 60 秒内重复订单被拒', () => {
  const fingerprint = '700.HK|Buy|100|LO|10'
  rejectWith(
    hkBuy(),
    context({ recentOrders: [{ fingerprint, at: NOW - 1_000 }] }),
    'DUPLICATE_ORDER',
  )
  // 超过窗口不算重复。
  assert.equal(validateOrder(hkBuy(), context({ recentOrders: [{ fingerprint, at: NOW - 61_000 }] })).ok, true)
  // 窗口边界：59.999s 内算重复。
  rejectWith(hkBuy(), context({ recentOrders: [{ fingerprint, at: NOW - 59_999 }] }), 'DUPLICATE_ORDER')
  // 同一张票的预留不判自己重复。
  assert.equal(
    validateOrder(
      hkBuy(),
      context({ recentOrders: [{ fingerprint, at: NOW - 1_000, ticketId: 'T000001' }], ignoreTicketId: 'T000001' }),
    ).ok,
    true,
  )
  // ticketIds 数组形式同样生效。
  assert.equal(
    validateOrder(
      hkBuy(),
      context({ recentOrders: [{ fingerprint, at: NOW - 1_000, ticketIds: ['T000002'] }], ignoreTicketId: 'T000002' }),
    ).ok,
    true,
  )
  assert.equal(
    validateOrder(hkBuy(), context({ recentOrders: [{ fingerprint, at: NOW - 1_000 }], unlimited: true })).ok,
    true,
  )
})

s.test('validateOrder 实盘确认码必需且不能猜错', () => {
  const liveCtx = (over = {}) => context({ mode: 'live', ...over })
  rejectWith(hkBuy(), liveCtx(), 'CONFIRM_REQUIRED')
  // 哈希路径：长度相同但不匹配。
  rejectWith(
    hkBuy({ confirm: 'whatever' }),
    liveCtx({ confirmInputHash: 'aabb', confirmNonceHash: 'aacc' }),
    'CONFIRM_MISMATCH',
  )
  // 长度不同也走同一错误码（timingSafeEqual 只对等长 buffer 有定义）。
  rejectWith(
    hkBuy({ confirm: 'whatever' }),
    liveCtx({ confirmInputHash: 'aabb', confirmNonceHash: 'aabbcc' }),
    'CONFIRM_MISMATCH',
  )
  // 哈希匹配即通过。
  assert.equal(
    validateOrder(hkBuy({ confirm: 'x' }), liveCtx({ confirmInputHash: 'aabb', confirmNonceHash: 'aabb' })).ok,
    true,
  )
  // 兼容旧调用：明文 nonce 比较大小写不敏感。
  assert.equal(validateOrder(hkBuy({ confirm: 'abcd' }), liveCtx({ confirmNonce: 'ABCD' })).ok, true)
  rejectWith(hkBuy({ confirm: 'zzzz' }), liveCtx({ confirmNonce: 'ABCD' }), 'CONFIRM_MISMATCH')
  // 只有 confirm 没有 nonce/哈希：拒绝。
  rejectWith(hkBuy({ confirm: 'x' }), liveCtx(), 'CONFIRM_REQUIRED')
  // 审核阶段 checkConfirm=false 不要求确认码。
  assert.equal(validateOrder(hkBuy(), liveCtx({ checkConfirm: false })).ok, true)
})

s.test('validateOrder 纸上盘忽略实盘确认码', () => {
  const result = validateOrder(hkBuy(), context({ mode: 'paper' }))
  assert.equal(result.ok, true)
})

s.test('validateOrder unlimited 仍执行结构性检查', () => {
  // 绕过的是金额/笔数/重复，不是市场是否开市或代码格式。
  rejectWith(
    { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'MO' },
    context({ unlimited: true, session: SESSION_CLOSED }),
    'MARKET_CLOSED',
  )
  rejectWith(hkBuy({ symbol: 'nope' }), context({ unlimited: true }), 'BAD_SYMBOL')
})

s.test('describeOrder 人类可读摘要', () => {
  assert.equal(describeOrder({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 10 }), '买入 700.HK 100 股，限价 10')
  assert.equal(describeOrder({ symbol: 'AAPL.US', side: 'Sell', quantity: 5, orderType: 'MO' }), '卖出 AAPL.US 5 股，市价')
})

await s.run()
