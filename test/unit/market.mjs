// White-box suite for lib/market.js — sessions, tick sizes, board lots.
//
// Every check passes a fixed `now`; nothing here reads the wall clock, so the
// suite behaves the same in any host time zone.
import assert from 'node:assert/strict'
import {
  MARKET_TZ,
  MARKET_CURRENCY,
  CURRENCY_MARKET,
  SESSIONS,
  normalizeMarket,
  marketOfCurrency,
  marketClock,
  parseExchangeTime,
  sessionState,
  isMarketOpen,
  tradingDayKey,
  tickSize,
  roundToTick,
  boardLot,
  describeSession,
} from '../../lib/market.js'
import { suite } from './_harness.mjs'

const s = suite('market')

const utc = (y, mo, d, h = 0, mi = 0, sec = 0) => Date.UTC(y, mo - 1, d, h, mi, sec)
const DAY = 86_400_000

// 2026-11-27 is a Friday. 2026-11-28 is Saturday. 2026-12-24 is Thursday.
const HK_FRI_1000 = utc(2026, 11, 27, 2) // 10:00 HKT
const HK_SAT_1000 = utc(2026, 11, 28, 2) // 10:00 HKT
const US_FRI_1000 = utc(2026, 11, 27, 15) // 10:00 EST (built-in half day)
const US_NORMAL_1000 = utc(2026, 11, 20, 15) // 10:00 EST, no early close

s.test('常量表覆盖三个市场', () => {
  assert.equal(MARKET_TZ.HK, 'Asia/Hong_Kong')
  assert.equal(MARKET_TZ.US, 'America/New_York')
  assert.equal(MARKET_TZ.CN, 'Asia/Shanghai')
  assert.deepEqual(MARKET_CURRENCY, { HK: 'HKD', US: 'USD', CN: 'CNH' })
  assert.deepEqual(CURRENCY_MARKET, { HKD: 'HK', USD: 'US', CNH: 'CN' })
  assert.equal(SESSIONS.HK.length, 2)
  assert.deepEqual(SESSIONS.CN[0], [570, 690])
})

s.test('normalizeMarket 接受代码与币种别名', () => {
  assert.equal(normalizeMarket('hk'), 'HK')
  assert.equal(normalizeMarket(' US '), 'US')
  assert.equal(normalizeMarket('cn'), 'CN')
  assert.equal(normalizeMarket('SH'), 'CN')
  assert.equal(normalizeMarket('sz'), 'CN')
  assert.equal(normalizeMarket('CNH'), 'CN')
  assert.equal(normalizeMarket('cny'), 'CN')
  assert.equal(normalizeMarket('HKD'), 'HK')
  assert.equal(normalizeMarket('usd'), 'US')
})

s.test('normalizeMarket 拒绝空值与未知代码', () => {
  assert.equal(normalizeMarket(''), null)
  assert.equal(normalizeMarket(null), null)
  assert.equal(normalizeMarket(undefined), null)
  assert.equal(normalizeMarket('JP'), null)
  assert.equal(normalizeMarket('700.HK'), null)
})

s.test('marketOfCurrency 大小写与未知值', () => {
  assert.equal(marketOfCurrency('HKD'), 'HK')
  assert.equal(marketOfCurrency('usd'), 'US')
  assert.equal(marketOfCurrency('cnh'), 'CN')
  assert.equal(marketOfCurrency(' CNY '), null) // CNY 只是 market 别名，不是币种表键
  assert.equal(marketOfCurrency(''), null)
  assert.equal(marketOfCurrency(undefined), null)
})

s.test('marketClock 返回港股交易所本地时间', () => {
  const clock = marketClock('HK', HK_FRI_1000)
  assert.equal(clock.market, 'HK')
  assert.equal(clock.timeZone, 'Asia/Hong_Kong')
  assert.equal(clock.date, '2026-11-27')
  assert.equal(clock.time, '10:00')
  assert.equal(clock.minutes, 600)
  assert.equal(clock.weekday, 5)
  assert.equal(clock.weekend, false)
})

s.test('marketClock 按交易所时区换算：同一时刻美股还是前一天', () => {
  // 02:00 UTC is 10:00 HKT but 21:00 the previous evening in New York.
  const us = marketClock('US', HK_FRI_1000)
  assert.equal(us.date, '2026-11-26')
  assert.equal(us.time, '21:00')
  assert.equal(us.weekday, 4)
  assert.equal(us.market, 'US')
})

s.test('marketClock 周末标记与未知市场', () => {
  const sat = marketClock('HK', HK_SAT_1000)
  assert.equal(sat.weekend, true)
  assert.equal(sat.weekday, 6)
  const unknown = marketClock('JP', HK_FRI_1000)
  assert.deepEqual(unknown, { market: null, open: false, phase: 'unknown', reason: '未知市场' })
})

s.test('parseExchangeTime 解析带时区后缀的 ISO 字符串', () => {
  const ms = Date.UTC(2026, 10, 27, 2, 0, 0)
  assert.equal(parseExchangeTime('2026-11-27T02:00:00Z'), ms)
  assert.equal(parseExchangeTime('2026-11-27 02:00:00Z'), ms)
  assert.equal(parseExchangeTime('2026-11-27T10:00:00+08:00'), ms)
  assert.equal(parseExchangeTime('2026-11-27T02:00:00.000Z'), ms)
})

s.test('parseExchangeTime 按市场时区解释墙上时间', () => {
  const expected = Date.UTC(2026, 10, 27, 2, 0, 0)
  assert.equal(parseExchangeTime('2026-11-27 10:00:00', 'HK'), expected)
  assert.equal(parseExchangeTime('2026-11-27 10:00', 'HK'), expected)
  // 港股是 UTC+8，没有夏令时。
  assert.equal(parseExchangeTime('2026-07-01 10:00:00', 'HK'), Date.UTC(2026, 6, 1, 2, 0, 0))
  // 美股夏令时 UTC-4、冬令时 UTC-5。
  assert.equal(parseExchangeTime('2026-07-01 12:00:00', 'America/New_York'), Date.UTC(2026, 6, 1, 16, 0, 0))
  assert.equal(parseExchangeTime('2026-01-15 12:00:00', 'America/New_York'), Date.UTC(2026, 0, 15, 17, 0, 0))
})

s.test('parseExchangeTime 保留毫秒并支持仅日期', () => {
  assert.equal(parseExchangeTime('2026-11-27 10:00:00.500', 'HK'), Date.UTC(2026, 10, 27, 2, 0, 0, 500))
  assert.equal(parseExchangeTime('2026-11-27', 'HK'), Date.UTC(2026, 10, 26, 16, 0, 0))
})

s.test('parseExchangeTime 非法输入返回 null', () => {
  assert.equal(parseExchangeTime(''), null)
  assert.equal(parseExchangeTime(null), null)
  assert.equal(parseExchangeTime(undefined), null)
  assert.equal(parseExchangeTime('not-a-time'), null)
  assert.equal(parseExchangeTime('2026-11-27T10:00:00+99:99'), null)
})

s.test('sessionState 港股盘中', () => {
  const state = sessionState('HK', HK_FRI_1000)
  assert.equal(state.session, 'open')
  assert.equal(state.open, true)
  assert.equal(state.reason, null)
  assert.equal(state.earlyClose, false)
  assert.equal(state.earlyCloseAt, null)
})

s.test('sessionState 港股盘前/午休/盘后', () => {
  const pre = sessionState('HK', utc(2026, 11, 27, 1)) // 09:00 HKT
  assert.equal(pre.session, 'pre')
  assert.equal(pre.open, false)
  assert.equal(pre.reason, '尚未开盘')
  const lunch = sessionState('HK', utc(2026, 11, 27, 4, 30)) // 12:30 HKT
  assert.equal(lunch.session, 'break')
  assert.equal(lunch.reason, '午间休市')
  const post = sessionState('HK', utc(2026, 11, 27, 9)) // 17:00 HKT
  assert.equal(post.session, 'post')
  assert.equal(post.reason, '已经收盘')
})

s.test('sessionState 收盘边界：12:00 是午休、16:00 是收盘', () => {
  assert.equal(sessionState('HK', utc(2026, 11, 27, 4)).session, 'break') // 12:00
  assert.equal(sessionState('HK', utc(2026, 11, 27, 7, 59)).session, 'open') // 15:59
  assert.equal(sessionState('HK', utc(2026, 11, 27, 8, 1)).session, 'post') // 16:01
})

s.test('sessionState 周末休市', () => {
  const state = sessionState('HK', HK_SAT_1000)
  assert.equal(state.open, false)
  assert.equal(state.session, 'closed')
  assert.equal(state.reason, '周末休市')
})

s.test('sessionState 配置的节假日休市', () => {
  const state = sessionState('HK', HK_FRI_1000, { holidays: { HK: ['2026-11-27'] } })
  assert.equal(state.open, false)
  assert.equal(state.reason, '节假日休市')
  // 日期带时间/对象两种写法都按前 10 位比较。
  const withTime = sessionState('HK', HK_FRI_1000, { holidays: { HK: ['2026-11-27T00:00:00'] } })
  assert.equal(withTime.reason, '节假日休市')
  const object = sessionState('HK', HK_FRI_1000, { holidays: { HK: [{ date: '2026-11-27' }] } })
  assert.equal(object.reason, '节假日休市')
  // 别的市场的假日不影响港股。
  assert.equal(sessionState('HK', HK_FRI_1000, { holidays: { US: ['2026-11-27'] } }).open, true)
})

s.test('sessionState 未知市场', () => {
  const state = sessionState('JP', HK_FRI_1000)
  assert.equal(state.session, 'unknown')
  assert.equal(state.open, false)
  assert.equal(state.reason, '未知市场')
})

s.test('sessionState 美股内置半日市：感恩节次日 13:00 收盘', () => {
  const open = sessionState('US', US_FRI_1000)
  assert.equal(open.open, true)
  assert.equal(open.earlyClose, true)
  assert.equal(open.earlyCloseAt, '13:00')
  // 13:00 整点已收盘。
  const closed = sessionState('US', utc(2026, 11, 27, 18))
  assert.equal(closed.open, false)
  assert.equal(closed.reason, '提前收盘（13:00 收盘）')
  // 12:59 仍然开市。
  assert.equal(sessionState('US', utc(2026, 11, 27, 17, 59)).open, true)
})

s.test('sessionState 美股平日正常时段', () => {
  assert.equal(sessionState('US', US_NORMAL_1000).open, true)
  assert.equal(sessionState('US', utc(2026, 11, 20, 21)).open, false) // 16:00 EST
  assert.equal(sessionState('US', utc(2026, 11, 20, 21)).reason, '已经收盘')
})

s.test('sessionState 港股内置半日市：平安夜 12:00 收盘', () => {
  assert.equal(sessionState('HK', utc(2026, 12, 24, 3, 59)).open, true) // 11:59
  const closed = sessionState('HK', utc(2026, 12, 24, 4)) // 12:00
  assert.equal(closed.open, false)
  assert.equal(closed.reason, '提前收盘（12:00 收盘）')
  // 下午时段被整个裁掉，14:00 也报提前收盘而不是午休。
  assert.equal(sessionState('HK', utc(2026, 12, 24, 6)).reason, '提前收盘（12:00 收盘）')
})

s.test('sessionState 自定义 earlyClose 覆盖内置半日市', () => {
  const table = { HK: { '2026-12-31': '11:30' } }
  assert.equal(sessionState('HK', utc(2026, 12, 31, 3, 29), { earlyClose: table }).open, true)
  const closed = sessionState('HK', utc(2026, 12, 31, 3, 30), { earlyClose: table })
  assert.equal(closed.open, false)
  assert.equal(closed.earlyCloseAt, '11:30')
  assert.equal(closed.reason, '提前收盘（11:30 收盘）')
})

s.test('sessionState 自定义 earlyClose 支持数组与数字分钟', () => {
  const array = [{ date: '2026-12-30', close: '11:00' }]
  assert.equal(sessionState('HK', utc(2026, 12, 30, 3), { earlyClose: array }).open, false) // 11:00
  assert.equal(sessionState('HK', utc(2026, 12, 30, 2, 59), { earlyClose: array }).open, true)
  const minutes = { HK: { '2026-12-29': 690 } } // 11:30
  const state = sessionState('HK', utc(2026, 12, 29, 4), { earlyClose: minutes })
  assert.equal(state.earlyCloseAt, '11:30')
})

s.test('sessionState A 股午休与收盘', () => {
  assert.equal(sessionState('CN', utc(2026, 11, 27, 2)).open, true) // 10:00
  assert.equal(sessionState('CN', utc(2026, 11, 27, 3, 30)).session, 'break') // 11:30
  assert.equal(sessionState('CN', utc(2026, 11, 27, 6)).open, true) // 14:00
  assert.equal(sessionState('CN', utc(2026, 11, 27, 7)).session, 'post') // 15:00
})

s.test('isMarketOpen 是 sessionState(...).open 的简写', () => {
  assert.equal(isMarketOpen('HK', HK_FRI_1000), true)
  assert.equal(isMarketOpen('HK', HK_SAT_1000), false)
  assert.equal(isMarketOpen('US', US_FRI_1000, { holidays: { US: ['2026-11-27'] } }), false)
})

s.test('tradingDayKey 按交易所本地日期，跨时区不同', () => {
  assert.equal(tradingDayKey('HK', HK_FRI_1000), '2026-11-27')
  // 02:00 UTC 在纽约还是 11-26 晚上。
  assert.equal(tradingDayKey('USD', HK_FRI_1000), '2026-11-26')
  assert.equal(tradingDayKey('CNH', HK_FRI_1000), '2026-11-27')
  // 无法解析时回落到港股。
  assert.equal(tradingDayKey('???', HK_FRI_1000), '2026-11-27')
})

s.test('tickSize 港股逐档跳价', () => {
  const cases = [
    [0.1, 0.001],
    [0.249, 0.001],
    [0.25, 0.005],
    [0.499, 0.005],
    [0.5, 0.01],
    [9.999, 0.01],
    [10, 0.02],
    [19.999, 0.02],
    [20, 0.05],
    [99.999, 0.05],
    [100, 0.1],
    [199.999, 0.1],
    [200, 0.2],
    [499.999, 0.2],
    [500, 0.5],
    [999.999, 0.5],
    [1000, 1],
    [1999.999, 1],
    [2000, 2],
    [4999.999, 2],
    [5000, 5],
  ]
  for (const [price, tick] of cases) assert.equal(tickSize('HK', price), tick, `tick at ${price}`)
})

s.test('tickSize 美股/ A 股/非法输入', () => {
  assert.equal(tickSize('US', 0.5), 0.0001)
  assert.equal(tickSize('US', 0.9999), 0.0001)
  assert.equal(tickSize('US', 1), 0.01)
  assert.equal(tickSize('US', 500), 0.01)
  assert.equal(tickSize('CN', 10), 0.01)
  assert.equal(tickSize('SH', 3.3), 0.01)
  assert.equal(tickSize('HK', 0), 0)
  assert.equal(tickSize('HK', -5), 0)
  assert.equal(tickSize('HK', NaN), 0)
  assert.equal(tickSize('HK', 'abc'), 0)
  // 未知市场走港股表（归一化失败时 resolved !== US/CN）。
  assert.equal(tickSize('JP', 100), 0.1)
})

s.test('roundToTick 按跳价四舍五入并保留正确小数位', () => {
  assert.equal(roundToTick('HK', 10.03), 10.02)
  assert.equal(roundToTick('HK', 10.019), 10.02)
  assert.equal(roundToTick('HK', 0.257), 0.255)
  assert.equal(roundToTick('HK', 88.9555), 88.95)
  assert.equal(roundToTick('HK', 88.15), 88.15)
  assert.equal(roundToTick('US', 1.234), 1.23)
  assert.equal(roundToTick('US', 0.12345), 0.1235)
  assert.equal(roundToTick('CN', 10.006), 10.01)
  assert.equal(roundToTick('HK', 5003.3), 5005)
  // tick 为 0（非法价格）时原样返回。
  assert.equal(roundToTick('HK', 0), 0)
  assert.equal(roundToTick('HK', -1), -1)
})

s.test('boardLot 优先行情、其次配置、最后市场默认', () => {
  assert.equal(boardLot('700.HK', { quote: { lotSize: 500 } }), 500)
  assert.equal(boardLot('700.HK', { config: { boardLots: { '700.HK': 400 } } }), 400)
  assert.equal(boardLot('700.HK', { config: { boardLots: { '700': 200 } } }), 200)
  assert.equal(boardLot('AAPL.US'), 1)
  assert.equal(boardLot('600519.SH'), 100)
  assert.equal(boardLot('000001.SZ'), 100)
})

s.test('boardLot 港股未知手数返回 null（不猜）', () => {
  assert.equal(boardLot('700.HK'), null)
  assert.equal(boardLot('700.HK', { quote: { lotSize: 0 }, config: { boardLots: {} } }), null)
  assert.equal(boardLot('700.HK', { config: { boardLots: { '700.HK': 0 } } }), null)
  assert.equal(boardLot('700.HK', { quote: { lotSize: 'abc' } }), null)
})

s.test('describeSession 只在休市时给出一句话', () => {
  assert.equal(describeSession(null), '')
  assert.equal(describeSession({ open: true, market: 'HK' }), '')
  assert.equal(
    describeSession({ open: false, market: 'HK', reason: '周末休市', time: '12:00' }),
    '港股当前不在交易时段（周末休市，交易所时间 12:00）',
  )
  assert.equal(describeSession({ open: false, market: 'US' }), '美股当前不在交易时段（休市，交易所时间 --:--）')
  assert.equal(describeSession({ open: false, market: 'CN', reason: '节假日休市' }), 'A股当前不在交易时段（节假日休市，交易所时间 --:--）')
  assert.equal(describeSession({ open: false, market: 'JP', reason: '休市' }), 'JP当前不在交易时段（休市，交易所时间 --:--）')
})

s.test('sessionState earlyClose 表无当日日期时不生效', () => {
  const table = { HK: { '2026-12-31': '11:30' } }
  const state = sessionState('HK', utc(2026, 12, 30, 2), { earlyClose: table }) // 12-30 10:00，表里只有 12-31
  assert.equal(state.open, true)
  assert.equal(state.earlyClose, false)
})

s.test('sessionState 未按市场分层的 earlyClose 日期表也可用', () => {
  // 顶层直接按日期给收盘时间（不区分市场）。
  const table = { '2026-12-31': '11:30' }
  assert.equal(sessionState('HK', utc(2026, 12, 31, 3, 29), { earlyClose: table }).open, true)
  const closed = sessionState('HK', utc(2026, 12, 31, 3, 30), { earlyClose: table })
  assert.equal(closed.open, false)
  assert.equal(closed.earlyCloseAt, '11:30')
})

s.test('sessionState 提前收盘早于开盘时间：全天无时段（防御分支）', () => {
  const state = sessionState('HK', utc(2026, 12, 31, 3), {
    earlyClose: { HK: { '2026-12-31': '05:00' } },
  })
  assert.equal(state.open, false)
  assert.equal(state.reason, '该市场没有配置交易时段')
  assert.equal(state.earlyClose, true)
  assert.equal(state.earlyCloseAt, '05:00')
})

s.test('parseExchangeTime 未知时区回落到宿主本地时间', () => {
  // 既不是市场代码也不是合法 IANA 时区：按宿主本地时区构造 Date，
  // 因此本地小时数应回到墙上时间的 10 点（与宿主时区无关）。
  const ts = parseExchangeTime('2026-11-27 10:00:00', 'Mars/Olympus')
  assert.equal(Number.isFinite(ts), true)
  assert.equal(new Date(ts).getHours(), 10)
  assert.equal(new Date(ts).getMinutes(), 0)
})

await s.run()
