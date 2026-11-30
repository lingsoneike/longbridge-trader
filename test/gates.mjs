// Gates that used to be missing: exchange sessions, per-currency caps, tick/lot
// checks, real fee tables, slippage, order TTL, corporate actions and shorts.
// Everything runs against a throwaway ledger under the OS temp dir.
import assert from 'node:assert/strict'
import { sessionState, marketClock, tickSize, roundToTick, boardLot, tradingDayKey } from '../lib/market.js'
import { estimateFees, applySlippage } from '../lib/costs.js'
import { quoteAgeMs } from '../lib/feed.js'
import { validateOrder } from '../lib/risk.js'
import { aggregate, resolveConfidence } from '../lib/evidence.js'
import { dailyOf, bumpDaily, emptyState, tradingDay, loadState, saveState } from '../lib/state.js'
import { orderStatusName, isPendingOrderStatus, newLiveIntent, upsertLiveIntent, findLiveIntent, pruneLiveIntents } from '../lib/live-journal.js'
import { PaperLedger } from '../lib/paper.js'
import { equityByCurrency, checkDirectives } from '../lib/pools.js'
import { pipelineExposure, checkPipeline } from '../lib/pipelines.js'
import { initialCashSetting, normalizeConfig } from '../lib/config.js'
import { kellyFraction, sizingCheck, riskBudgetShares } from '../lib/quant.js'
import { tokenAudience } from '../lib/sdk.js'
import { modeState, transition, isBrokerMode } from '../lib/mode.js'
import { createTicket, reviewTicket, consumeTicket, exportTickets, importTickets, getTicket, ticketModeMismatch, confirmCodeFor, confirmMatches } from '../lib/tickets.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

let n = 0
const t = (name, fn) => {
  try {
    fn()
    n += 1
    console.log('ok  ', name)
  } catch (error) {
    console.log('FAIL', name, '\n', error.message)
    process.exitCode = 1
  }
}

// Friday 2026-11-27 14:00 HKT = 06:00 UTC
const hkAfternoon = Date.parse('2026-11-27T06:00:00Z')
const hkNight = Date.parse('2026-11-27T14:00:00Z')

t('HK session open in the afternoon', () => {
  const s = sessionState('HK', hkAfternoon)
  assert.equal(s.open, true)
  assert.equal(s.session, 'open')
  assert.equal(s.date, '2026-11-27')
})

t('HK session closed at night with a reason', () => {
  const s = sessionState('HK', hkNight)
  assert.equal(s.open, false)
  assert.match(s.reason, /收盘/)
})

t('weekend is closed', () => {
  const s = sessionState('HK', Date.parse('2026-11-28T04:00:00Z'))
  assert.equal(s.session, 'closed')
  assert.match(s.reason, /周末/)
})

t('holiday list closes the session', () => {
  const s = sessionState('HK', hkAfternoon, { holidays: { HK: ['2026-11-27'] } })
  assert.equal(s.open, false)
  assert.match(s.reason, /节假日/)
})

t('tick sizes follow the HKEX table', () => {
  assert.equal(tickSize('HK', 0.5), 0.01)
  assert.equal(tickSize('HK', 10), 0.02)
  assert.equal(tickSize('HK', 500), 0.5)
  assert.equal(roundToTick('HK', 10.005), 10)
})

t('board lot prefers the quote', () => {
  assert.equal(boardLot('700.HK', { quote: { lotSize: 100 } }), 100)
  assert.equal(boardLot('700.HK', { config: { boardLots: { '700.HK': 500 } } }), 500)
  assert.equal(boardLot('AAPL.US', {}), 1)
})

t('HK buy pays stamp duty and levies', () => {
  const fee = estimateFees({ market: 'HK', side: 'BUY', quantity: 100, price: 500 })
  const stamp = fee.lines.find((line) => line.code === 'STAMP')
  assert.equal(stamp.amount, 50)
  assert.ok(fee.total > 50)
})

t('US sell pays SEC and TAF', () => {
  const fee = estimateFees({ market: 'US', side: 'SELL', quantity: 100, price: 200 })
  assert.ok(fee.lines.some((line) => line.code === 'SEC'))
  assert.ok(fee.lines.some((line) => line.code === 'TAF'))
})

t('slippage moves against the trader', () => {
  assert.ok(applySlippage(100, { side: 'Buy', bps: 10 }) > 100)
  assert.ok(applySlippage(100, { side: 'Sell', bps: 10 }) < 100)
})

const cfg = {
  maxOrderNotional: { HKD: 100000, USD: 20000 },
  maxDailyOrders: 10,
  maxDailyNotional: { HKD: 300000, USD: 60000 },
  allowedMarkets: ['HK', 'US'],
  minConfidence: 0.65,
}

const baseCtx = {
  config: cfg,
  mode: 'paper',
  dailyCount: 0,
  dailyNotional: 0,
  quote: { lastDone: 500, price: 500, lotSize: 100 },
  recentOrders: [],
  poolAvailable: 500000,
  poolLabel: '短线池（HKD）',
  now: hkNight,
  session: sessionState('HK', hkNight),
  holidays: {},
}

t('closed market refuses a market order', () => {
  const out = validateOrder({ symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'MO' }, baseCtx)
  assert.equal(out.ok, false)
  assert.equal(out.code, 'MARKET_CLOSED')
})

t('closed market still accepts a resting limit order', () => {
  const out = validateOrder({ symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 500 }, baseCtx)
  assert.equal(out.ok, true, out.code + ' ' + out.message)
  assert.equal(out.order.session.open, false)
})

t('open market accepts a normal lot on a valid tick', () => {
  const out = validateOrder(
    { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 500 },
    { ...baseCtx, now: hkAfternoon, session: sessionState('HK', hkAfternoon) },
  )
  assert.equal(out.ok, true, out.code + ' ' + out.message)
  assert.equal(out.order.currency, 'HKD')
})

t('odd lot is refused', () => {
  const out = validateOrder(
    { symbol: '700.HK', side: 'buy', quantity: 1, orderType: 'LO', price: 500 },
    { ...baseCtx, now: hkAfternoon, session: sessionState('HK', hkAfternoon) },
  )
  assert.equal(out.ok, false)
  assert.equal(out.code, 'BAD_LOT')
})

t('off-tick price is refused', () => {
  const out = validateOrder(
    { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 500.13 },
    { ...baseCtx, now: hkAfternoon, session: sessionState('HK', hkAfternoon) },
  )
  assert.equal(out.ok, false)
  assert.equal(out.code, 'BAD_TICK')
})

t('per-currency notional cap applies to the order currency', () => {
  const out = validateOrder(
    { symbol: 'AAPL.US', side: 'buy', quantity: 200, orderType: 'LO', price: 190 },
    {
      ...baseCtx,
      now: Date.parse('2026-11-27T15:00:00Z'),
      quote: { lastDone: 190, price: 190, lotSize: 1 },
      session: sessionState('US', Date.parse('2026-11-27T15:00:00Z')),
      poolAvailable: 500000,
    },
  )
  assert.equal(out.ok, false)
  assert.equal(out.code, 'NOTIONAL_LIMIT')
})

t('zero evidence caps below the floor', () => {
  const agg = aggregate([], { symbol: '700.HK' })
  assert.ok(agg.cap <= 0.5 + 1e-9, `cap=${agg.cap}`)
  const resolved = resolveConfidence(0.9, { cap: agg.cap, min: 0.65 })
  assert.equal(resolved.ok, false)
  assert.equal(resolved.code, 'CONFIDENCE_UNSUPPORTED')
})

t('daily bucket rolls over on the exchange day, not local midnight', () => {
  const state = emptyState()
  bumpDaily(state, 'USD', { notional: 1000, now: Date.parse('2026-11-27T20:00:00Z') })
  const sameUsDay = dailyOf(state, 'USD', Date.parse('2026-11-28T02:00:00Z')) // 22:00 HKT, still Fri in NY
  assert.equal(sameUsDay.count, 1)
  const nextUsDay = dailyOf(state, 'USD', Date.parse('2026-11-30T15:00:00Z'))
  assert.equal(nextUsDay.count, 0)
})

t('paper ledger refuses a fill while closed and rests a limit order', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'lbt-')), 'paper.json')
  const paper = new PaperLedger(file, { HKD: 1000000 })
  const out = paper.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 480,
    quote: { lastDone: 500, price: 500 },
    now: hkNight,
    session: sessionState('HK', hkNight),
  })
  assert.equal(out.ok, true, out.code + ' ' + out.message)
  assert.equal(out.order.status, 'New')
  assert.ok(out.order.expiresAt > hkNight)
  assert.ok(out.order.reservation > 0)
  // market order while closed is refused, not queued
  const mo = paper.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'MO',
    price: null,
    quote: { lastDone: 500, price: 500 },
    now: hkNight,
    session: sessionState('HK', hkNight),
  })
  assert.equal(mo.ok, false)
  assert.equal(mo.code, 'MARKET_CLOSED')
})

t('paper fill at the open is charged real fees and slippage', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'lbt-')), 'paper.json')
  const paper = new PaperLedger(file, { HKD: 1000000 })
  const open = Date.parse('2026-11-30T02:00:00Z') // Mon 10:00 HKT
  const out = paper.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 520,
    quote: { lastDone: 500, price: 500 },
    now: open,
    session: sessionState('HK', open),
  })
  assert.equal(out.ok, true, out.code + ' ' + out.message)
  assert.equal(out.order.status, 'Filled')
  assert.ok(out.order.avgFillPrice >= 500, 'slippage must not favour the buyer')
  assert.ok(out.order.fees.total > out.order.fees.commission, 'stamp duty + levies must be charged')
})

t('resting order expires instead of waiting forever', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'lbt-')), 'paper.json')
  const paper = new PaperLedger(file, { HKD: 1000000 })
  const open = Date.parse('2026-11-30T02:00:00Z')
  paper.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 400,
    quote: { lastDone: 500, price: 500 },
    now: open,
    session: sessionState('HK', open),
    orderTtlMs: 60_000,
  })
  const later = open + 120_000
  const fills = paper.sweep({ '700.HK': { lastDone: 500 } }, { now: later, sessions: { HK: sessionState('HK', later) } })
  assert.equal(fills.length, 1)
  assert.equal(fills[0].status, 'Expired')
})

t('corporate action split keeps cost basis aligned', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'lbt-')), 'paper.json')
  const paper = new PaperLedger(file, { HKD: 1000000 })
  const open = Date.parse('2026-11-30T02:00:00Z')
  paper.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 520,
    quote: { lastDone: 500, price: 500 },
    now: open,
    session: sessionState('HK', open),
  })
  const before = { ...paper.state.positions['700.HK'] }
  const split = paper.applySplit('700.HK', { ratio: 2 })
  assert.equal(split.ok, true)
  const after = paper.state.positions['700.HK']
  assert.equal(after.quantity, before.quantity * 2)
  assert.ok(Math.abs(after.avgCost * after.quantity - before.avgCost * before.quantity) < 1e-6)
})

t('paper shorts open on margin and close on buy-back', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'lbt-')), 'paper.json')
  const paper = new PaperLedger(file, { HKD: 1000000 })
  const open = Date.parse('2026-11-30T02:00:00Z')
  const short = paper.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 100,
    orderType: 'MO',
    quote: { lastDone: 500, price: 500 },
    now: open,
    session: sessionState('HK', open),
    allowShort: true,
  })
  assert.equal(short.ok, true, short.code + ' ' + short.message)
  assert.equal(Object.keys(paper.state.shorts).length, 1)
  const cover = paper.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'MO',
    quote: { lastDone: 490, price: 490 },
    now: open + 60_000,
    session: sessionState('HK', open + 60_000),
  })
  assert.equal(cover.ok, true, cover.code)
  assert.equal(Object.keys(paper.state.shorts).length, 0)
})

t('quote age is measured, and an untimed quote is unknown rather than fresh', () => {
  const now = Date.parse('2026-11-28T08:00:00Z')
  assert.equal(quoteAgeMs({ timestamp: now - 30_000 }, now), 30_000)
  assert.equal(quoteAgeMs({ quotedAt: '2026-11-28 16:00:00' }, now), 0)
  assert.equal(quoteAgeMs({ quotedAt: null }, now), null)
  assert.equal(quoteAgeMs({}, now), null)
})

t('live needs the ticket nonce, not a phrase derived from the order', () => {
  const open = sessionState('HK', hkAfternoon)
  const ctxLive = { ...baseCtx, mode: 'live', now: hkAfternoon, session: open, confirmNonce: 'A1B2C3D4' }
  const input = { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 500 }
  // Even with the nonce known, the caller has to pass it: the check is "did you
  // read the code off the panel", not "does the ticket happen to contain one".
  assert.equal(validateOrder(input, ctxLive).code, 'CONFIRM_REQUIRED')
  assert.equal(validateOrder(input, { ...ctxLive, confirmNonce: null }).code, 'CONFIRM_REQUIRED')
  assert.equal(validateOrder({ ...input, confirm: '' }, ctxLive).code, 'CONFIRM_REQUIRED')
  assert.equal(validateOrder({ ...input, confirm: 'BUY 700.HK 100' }, ctxLive).code, 'CONFIRM_MISMATCH')
  assert.equal(validateOrder({ ...input, confirm: ' a1b2c3d4 ' }, ctxLive).ok, true)
})

t('an identical order inside a minute is refused', () => {
  const open = sessionState('HK', hkAfternoon)
  const ctx = { ...baseCtx, now: hkAfternoon, session: open }
  const input = { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 500 }
  const first = validateOrder(input, ctx)
  assert.equal(first.ok, true, first.code)
  const again = validateOrder(input, { ...ctx, recentOrders: [{ fingerprint: first.order.fingerprint, at: hkAfternoon - 5000 }] })
  assert.equal(again.ok, false)
  assert.equal(again.code, 'DUPLICATE_ORDER')
  const later = validateOrder(input, { ...ctx, recentOrders: [{ fingerprint: first.order.fingerprint, at: hkAfternoon - 61_000 }] })
  assert.equal(later.ok, true, later.code)
})

// --- regressions from the 2026-11-28 review -------------------------------

t('a per-currency cap that lacks the traded currency is a hard refusal, not "unlimited"', () => {
  const open = sessionState('HK', hkAfternoon)
  const ctx = {
    ...baseCtx,
    now: hkAfternoon,
    session: open,
    quote: { lastDone: 500, lotSize: 1 },
    config: { ...cfg, maxOrderNotional: { HKD: 100000 } },
  }
  const out = validateOrder({ symbol: 'AAPL.US', side: 'buy', quantity: 10, orderType: 'LO', price: 500 }, ctx)
  assert.equal(out.ok, false)
  assert.equal(out.code, 'LIMIT_NOT_CONFIGURED')
})

t('budgeting a buy at min(limit, last) understated the cash the broker holds', () => {
  const open = sessionState('HK', hkAfternoon)
  const ctx = { ...baseCtx, now: hkAfternoon, session: open, config: { ...cfg, maxOrderNotional: 100000 } }
  // Limit 900 vs last 500: a min() budget read 500*200=100k and passed, while the
  // broker would reserve 900*200=180k.
  const out = validateOrder({ symbol: '700.HK', side: 'buy', quantity: 200, orderType: 'LO', price: 900 }, ctx)
  assert.equal(out.ok, false, 'should exceed the 100k cap at the larger reference price')
  assert.equal(out.code, 'NOTIONAL_LIMIT')
})

t('a sell is not blocked by a full pool budget', () => {
  const open = sessionState('HK', hkAfternoon)
  const ctx = { ...baseCtx, now: hkAfternoon, session: open, poolAvailable: 0 }
  const out = validateOrder({ symbol: '700.HK', side: 'sell', quantity: 100, orderType: 'LO', price: 500 }, ctx)
  assert.equal(out.ok, true, out.code)
})

t('an HK live order without a known board lot is refused', () => {
  const open = sessionState('HK', hkAfternoon)
  const ctx = {
    ...baseCtx,
    mode: 'live',
    now: hkAfternoon,
    session: open,
    quote: { lastDone: 500, price: 500 },
    config: { ...cfg, boardLots: {} },
    confirmNonce: 'A1B2C3D4',
  }
  const out = validateOrder({ symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 500, confirm: 'A1B2C3D4' }, ctx)
  assert.equal(out.ok, false)
  assert.equal(out.code, 'LOT_UNKNOWN')
})

t('the confirmation error never repeats the code back', () => {
  const open = sessionState('HK', hkAfternoon)
  const ctxLive = { ...baseCtx, mode: 'live', now: hkAfternoon, session: open, confirmNonce: 'A1B2C3D4' }
  const input = { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 500 }
  for (const out of [validateOrder(input, ctxLive), validateOrder({ ...input, confirm: 'WRONG' }, ctxLive)]) {
    assert.equal(out.ok, false)
    assert.equal(String(out.message).includes('A1B2C3D4'), false, 'the nonce must not be echoed')
  }
})

t('a ticket only executes in the mode it was proposed in', () => {
  const ticket = createTicket({
    role: 'short',
    fields: { symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 500, notional: 50000 },
    thesis: '测试票据模式绑定：提案在 paper，切到 live 后不能执行。',
    snapshot: { price: 500, at: hkAfternoon },
    mode: 'paper',
  })
  assert.equal(ticket.mode, 'paper')
  const mismatch = ticketModeMismatch(ticket, 'live')
  assert.equal(mismatch.code, 'MODE_CHANGED')
  assert.equal(ticketModeMismatch(ticket, 'paper'), null)
})

t('a shadow ticket can bind to the Longbridge paper account', () => {
  const ticket = createTicket({
    role: 'short',
    fields: { symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 500, notional: 50000 },
    thesis: '低置信度实盘提案转长桥模拟账户，票据必须记住这个账本。',
    snapshot: { price: 500, at: hkAfternoon },
    mode: 'live',
    book: 'broker-paper',
  })
  assert.equal(ticket.book, 'broker-paper')
  assert.ok(ticket.signature)
  assert.equal(JSON.stringify(exportTickets()).includes('"nonce"'), false)
})

t('a persisted ticket whose status was edited back to approved fails the signature', () => {
  const ticket = createTicket({
    role: 'short',
    fields: { symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 500, notional: 50000 },
    thesis: '测试持久化票据被篡改后不再被信任。',
    snapshot: { price: 500, at: hkAfternoon },
    mode: 'paper',
  })
  const reviewed = reviewTicket(ticket.id, {
    config: cfg,
    mode: 'paper',
    dailyCount: 0,
    dailyNotional: 0,
    quote: { lastDone: 500, lotSize: 100 },
    now: hkAfternoon,
    session: sessionState('HK', hkAfternoon),
    recentOrders: [],
    ignoreTicketId: ticket.id,
  })
  assert.equal(reviewed.ok, true, reviewed.code)
  const consumed = consumeTicket(ticket.id, hkAfternoon)
  assert.equal(consumed.ok, true, consumed.code)
  const snapshot = exportTickets().map((item) => ({ ...item }))
  const forged = snapshot.map((item) => (item.id === ticket.id ? { ...item, status: 'approved' } : item))
  importTickets(forged, hkAfternoon)
  assert.equal(getTicket(ticket.id).status, 'used', 'a replayed "approved" must not come back')
})

t('relying on the ticket fingerprint at proposal time stops the double-submit race', () => {
  const open = sessionState('HK', hkAfternoon)
  const ctx = { ...baseCtx, now: hkAfternoon, session: open }
  const input = { symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 500 }
  const first = validateOrder(input, ctx)
  assert.equal(first.ok, true, first.code)
  // Two tickets for the same order: the proposal now reserves the fingerprint, so
  // the second one is refused even before either is executed.
  const second = validateOrder(input, {
    ...ctx,
    recentOrders: [{ fingerprint: first.order.fingerprint, at: hkAfternoon - 1000, ticketId: 'T000001' }],
  })
  assert.equal(second.code, 'DUPLICATE_ORDER')
  // ...but the ticket that owns the reservation can still be reviewed and executed.
  const own = validateOrder(input, {
    ...ctx,
    recentOrders: [{ fingerprint: first.order.fingerprint, at: hkAfternoon - 1000, ticketId: 'T000001' }],
    ignoreTicketId: 'T000001',
  })
  assert.equal(own.ok, true, own.code)
})

t('opening and closing a short at the same price loses exactly the fees', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lbtrade-gates-'))
  const book = new PaperLedger(path.join(dir, 'paper.json'), { initialCash: 1_000_000 })
  const open = sessionState('HK', hkAfternoon)
  const quote = { lastDone: 10, price: 10, lotSize: 100, quotedAt: new Date(hkAfternoon).toISOString(), timestamp: hkAfternoon }
  const before = book.state.cash.HKD
  const opened = book.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 100,
    orderType: 'MO',
    quote,
    now: hkAfternoon,
    session: open,
    allowShort: true,
  })
  assert.equal(opened.ok, true, opened.code)
  const closed = book.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'MO',
    quote,
    now: hkAfternoon + 1000,
    session: open,
  })
  assert.equal(closed.ok, true, closed.code)
  const spent = before - book.state.cash.HKD
  assert.ok(spent > 0, `a round trip must cost money, cash moved by ${spent}`)
  assert.ok(spent < 50, `the loss should be fees only, cash moved by ${spent}`)
})

t('a short opened by one pipeline cannot be increased by another', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lbtrade-gates-'))
  const book = new PaperLedger(path.join(dir, 'paper.json'), { HKD: 1_000_000 })
  const open = sessionState('HK', hkAfternoon)
  const quote = { lastDone: 10, price: 10, lotSize: 100, quotedAt: new Date(hkAfternoon).toISOString(), timestamp: hkAfternoon }
  const first = book.place({
    symbol: '700.HK', side: 'Sell', quantity: 100, orderType: 'MO', quote,
    now: hkAfternoon, session: open, allowShort: true, pipeline: 'PL000001',
  })
  assert.equal(first.ok, true, first.code)
  const second = book.place({
    symbol: '700.HK', side: 'Sell', quantity: 100, orderType: 'MO', quote,
    now: hkAfternoon + 1000, session: open, allowShort: true, pipeline: 'PL000002',
  })
  assert.equal(second.ok, false)
  assert.equal(second.code, 'PIPELINE_CONFLICT')
})

t('a cover is attributed to the pipeline that owns the short', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lbtrade-gates-'))
  const book = new PaperLedger(path.join(dir, 'paper.json'), { HKD: 1_000_000 })
  const open = sessionState('HK', hkAfternoon)
  const quote = { lastDone: 10, price: 10, lotSize: 100, quotedAt: new Date(hkAfternoon).toISOString(), timestamp: hkAfternoon }
  const opened = book.place({
    symbol: '700.HK', side: 'Sell', quantity: 100, orderType: 'MO', quote,
    now: hkAfternoon, session: open, allowShort: true, pipeline: 'PL000001',
  })
  assert.equal(opened.ok, true, opened.code)
  const covered = book.place({
    symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'MO', quote,
    now: hkAfternoon + 1000, session: open, pipeline: 'PL000002',
  })
  assert.equal(covered.ok, true, covered.code)
  assert.equal(covered.order.pipeline, 'PL000001')
  assert.ok(covered.order.realizedByPipeline.PL000001 !== undefined)
})

t('shadow positions never consume pipeline exposure', () => {
  const state = {
    positions: { '700.HK': { symbol: '700.HK', quantity: 100, lastPrice: 500, pipeline: 'PL000001', book: 'shadow' } },
    shorts: { '5.HK': { symbol: '5.HK', quantity: 100, lastPrice: 50, pipeline: 'PL000001', book: 'shadow' } },
    orders: [
      { id: 'P1', symbol: '700.HK', side: 'Buy', status: 'New', quantity: 100, limitPrice: 500, pipeline: 'PL000001', book: 'shadow' },
    ],
  }
  const exposure = pipelineExposure(state, { id: 'PL000001' })
  assert.equal(exposure.marketValue, 0)
  assert.equal(exposure.quantity, 0)
  assert.equal(exposure.restingNotional, 0)
})

t('paper initial cash accepts per-currency objects', () => {
  assert.deepEqual(initialCashSetting({ HKD: 500000, usd: 20000, CNH: -1 }), { HKD: 500000, USD: 20000 })
  assert.equal(initialCashSetting(250000), 250000)
  assert.equal(initialCashSetting(null), 1000000)
})

t('a split rescales resting orders instead of leaving them marketable', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lbtrade-gates-'))
  const book = new PaperLedger(path.join(dir, 'paper.json'), { initialCash: 1_000_000 })
  const open = sessionState('HK', hkAfternoon)
  const quote = { lastDone: 500, price: 500, lotSize: 100, quotedAt: new Date(hkAfternoon).toISOString(), timestamp: hkAfternoon }
  const held = book.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'MO',
    quote,
    now: hkAfternoon,
    session: open,
  })
  assert.equal(held.ok, true, held.code)
  const placed = book.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 100,
    orderType: 'LO',
    price: 400,
    quote,
    now: hkAfternoon + 1000,
    session: { open: false, reason: '收盘' },
  })
  assert.equal(placed.ok, true, placed.code)
  const result = book.applySplit('700.HK', { ratio: 2, now: new Date(hkAfternoon + 2000) })
  assert.equal(result.ok, true, result.code)
  const resting = book.state.orders.find((order) => order.status === 'New')
  assert.equal(resting.quantity, 200)
  assert.equal(resting.limitPrice, 200)
})

t('an exported ticket never carries the plaintext confirmation code', () => {
  const ticket = createTicket({
    role: 'short',
    fields: { symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 500, notional: 50000 },
    thesis: '测试票据导出不得带明文确认码。',
    snapshot: { price: 500, at: hkAfternoon },
    mode: 'live',
  })
  const exported = exportTickets().find((item) => item.id === ticket.id)
  assert.equal(ticket.signature === null, false, 'proposed tickets must be signed too')
  assert.equal('nonce' in exported, false, 'the plaintext nonce must not be exported')
  assert.match(exported.nonceHash, /^[0-9a-f]{64}$/)
  assert.equal(confirmCodeFor(ticket.id), null, 'a proposed ticket has no human code')
})

t('the confirmation hash, not a phrase, is what the executor checks', () => {
  const ticket = createTicket({
    role: 'short',
    fields: { symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 500, notional: 50000 },
    thesis: '测试确认码只以哈希形式保存和比对。',
    snapshot: { price: 500, at: hkAfternoon },
    mode: 'live',
  })
  const reviewed = reviewTicket(ticket.id, {
    config: cfg,
    mode: 'live',
    dailyCount: 0,
    dailyNotional: 0,
    quote: { lastDone: 500, lotSize: 100 },
    now: Date.now(),
    session: sessionState('HK', hkAfternoon),
    recentOrders: [],
    ignoreTicketId: ticket.id,
  })
  assert.equal(reviewed.ok, true, reviewed.code)
  const code = confirmCodeFor(ticket.id)
  assert.equal(typeof code, 'string')
  assert.equal(confirmMatches(getTicket(ticket.id), code), true)
  assert.equal(confirmMatches(getTicket(ticket.id), 'WRONG'), false)
})

t('a used ticket cannot be edited back to proposed and replayed', () => {
  const ticket = createTicket({
    role: 'short',
    fields: { symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 500, notional: 50000 },
    thesis: '测试已用票据的状态回归会被拒绝。',
    snapshot: { price: 500, at: hkAfternoon },
    mode: 'paper',
  })
  const reviewed = reviewTicket(ticket.id, {
    config: cfg,
    mode: 'paper',
    dailyCount: 0,
    dailyNotional: 0,
    quote: { lastDone: 500, lotSize: 100 },
    now: hkAfternoon,
    session: sessionState('HK', hkAfternoon),
    recentOrders: [],
    ignoreTicketId: ticket.id,
  })
  assert.equal(reviewed.ok, true, reviewed.code)
  assert.equal(consumeTicket(ticket.id, hkAfternoon).ok, true)
  const forged = exportTickets().map((item) => (item.id === ticket.id ? { ...item, status: 'proposed' } : item))
  importTickets(forged, hkAfternoon)
  assert.equal(getTicket(ticket.id).status, 'used')
})

t('a zero daily cap blocks instead of becoming ten', () => {
  const ctx = { ...baseCtx, now: hkAfternoon, session: sessionState('HK', hkAfternoon), config: { ...baseCtx.config, maxDailyOrders: 0 } }
  const out = validateOrder({ symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 500 }, ctx)
  assert.equal(out.ok, false)
  assert.equal(out.code, 'DAILY_LIMIT')
})

t('a reducing sell is not blocked by the daily counters', () => {
  const ctx = {
    ...baseCtx,
    now: hkAfternoon,
    session: sessionState('HK', hkAfternoon),
    dailyCount: 99,
    dailyNotional: 9_999_999,
    reduceRisk: true,
  }
  const out = validateOrder({ symbol: '700.HK', side: 'Sell', quantity: 100, orderType: 'LO', price: 500 }, ctx)
  assert.equal(out.ok, true, `${out.code}: ${out.message}`)
})

t('a resting buy whose reservation consumes all cash still fills in one sweep', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lbtrade-gates-'))
  const book = new PaperLedger(path.join(dir, 'paper.json'), { initialCash: 100_000 })
  const open = sessionState('HK', hkAfternoon)
  const placed = book.place({
    symbol: '700.HK',
    side: 'Buy',
    quantity: 1000,
    orderType: 'LO',
    price: 90,
    quote: { lastDone: 100, price: 100, lotSize: 100, timestamp: hkAfternoon },
    now: hkAfternoon,
    session: { open: false, reason: '收盘' },
  })
  assert.equal(placed.ok, true, placed.code)
  book.sweep({ '700.HK': { lastDone: 89, price: 89, lotSize: 100, timestamp: hkAfternoon + 1000 } }, { now: hkAfternoon + 1000 })
  const order = book.state.orders.find((item) => item.id === placed.order.id)
  assert.equal(order.status, 'Filled')
  assert.equal(book.state.positions['700.HK'].quantity, 1000)
})

t('short liability is subtracted from account equity', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lbtrade-gates-'))
  const book = new PaperLedger(path.join(dir, 'paper.json'), { initialCash: 1_000_000 })
  const open = sessionState('HK', hkAfternoon)
  const opened = book.place({
    symbol: '700.HK',
    side: 'Sell',
    quantity: 100,
    orderType: 'MO',
    quote: { lastDone: 100, price: 100, lotSize: 100, timestamp: hkAfternoon },
    now: hkAfternoon,
    session: open,
    allowShort: true,
  })
  assert.equal(opened.ok, true, opened.code)
  const equity = equityByCurrency(book.state, { '700.HK': { lastDone: 100 } }).HKD
  assert.ok(Math.abs(equity - (book.state.cash.HKD - 10_000)) < 1e-6, `equity should net the 10k short, got ${equity}`)
})

t('numeric OrderStatus values map to names and pending states', () => {
  const status = { Unknown: 0, Filled: 5, WaitToNew: 6, New: 7, PartialFilled: 11, Rejected: 14, Canceled: 15 }
  assert.equal(orderStatusName(status, 7), 'New')
  assert.equal(orderStatusName(status, '7'), 'New')
  assert.equal(isPendingOrderStatus(7), true)
  assert.equal(isPendingOrderStatus(11), true)
  assert.equal(isPendingOrderStatus(5), false)
  assert.equal(isPendingOrderStatus(15), false)
})

t('an unknown live intent survives restart before it has an orderId', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lbtrade-gates-'))
  const file = path.join(dir, 'state.json')
  const now = Date.now()
  const state = emptyState()
  state.liveOrders = [
    newLiveIntent(
      {
        clientRequestId: 'c-unknown-1',
        ticketId: 'T000001',
        symbol: '700.HK',
        side: 'Buy',
        quantity: 100,
        state: 'unknown',
      },
      now,
    ),
  ]
  assert.equal(saveState(file, state, { now }), true)
  const loaded = loadState(file, { now: now + 1_000 }).state
  assert.equal(loaded.liveOrders.length, 1)
  assert.equal(loaded.liveOrders[0].clientRequestId, 'c-unknown-1')
  assert.equal(loaded.liveOrders[0].orderId, null)
})

t('live intents merge by clientRequestId and preserve their pipeline', () => {
  const now = Date.now()
  let rows = [
    newLiveIntent(
      { clientRequestId: 'c-2', ticketId: 'T000002', symbol: '700.HK', pipeline: 'PL000001', state: 'submitting' },
      now,
    ),
  ]
  rows = upsertLiveIntent(rows, { clientRequestId: 'c-2', orderId: '123456', state: 'accepted' }, now + 10)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].orderId, '123456')
  assert.equal(rows[0].state, 'accepted')
  assert.equal(rows[0].pipeline, 'PL000001')
  assert.equal(findLiveIntent(rows, { orderId: '123456' }).clientRequestId, 'c-2')
})

t('rejected live intents are pruned, unresolved ones survive any age', () => {
  const now = Date.now()
  const rows = [
    newLiveIntent({ clientRequestId: 'c-keep', ticketId: 'T1', state: 'unknown' }, now),
    newLiveIntent({ clientRequestId: 'c-rejected', ticketId: 'T2', state: 'rejected' }, now),
    newLiveIntent({ clientRequestId: 'c-old', ticketId: 'T3', state: 'unknown' }, now - 31 * 86_400_000),
  ]
  const kept = pruneLiveIntents(rows, now)
  // 31 天前仍未对上的意图不能静默删掉：它可能真的是一条券商已受理的实盘单。
  assert.deepEqual(kept.map((row) => row.clientRequestId), ['c-keep', 'c-old'])
})

t('kelly fraction matches the closed form and flags no edge', () => {
  const k = kellyFraction(0.65, 2.5)
  assert.ok(Math.abs(k.raw - 0.51) < 1e-9)
  assert.ok(Math.abs(k.half - 0.255) < 1e-9)
  assert.ok(Math.abs(k.breakevenWinRate - 1 / 3.5) < 1e-9)
  assert.ok(k.edge > 0)
  const noEdge = kellyFraction(0.25, 2.5)
  assert.ok(noEdge.edge < 0)
  assert.equal(kellyFraction(0, 2), null)
  assert.equal(kellyFraction(0.5, 0), null)
})

t('sizing check flags oversize, undersize and negative edge', () => {
  const base = { equity: 1_000_000, confidence: 0.65, rewardRisk: 2.5, stopPct: 0.08 }
  const small = sizingCheck({ ...base, notional: 50_000 })
  assert.equal(small.verdict, 'undersized')
  assert.ok(Math.abs(small.suggestedNotional - 250_000) < 1e-6)
  const big = sizingCheck({ ...base, notional: 500_000 })
  assert.equal(big.verdict, 'oversized')
  const aligned = sizingCheck({ ...base, notional: 250_000 })
  assert.equal(aligned.verdict, 'aligned')
  const bad = sizingCheck({ ...base, notional: 10_000, confidence: 0.2 })
  assert.equal(bad.verdict, 'negative-edge')
  const unknown = sizingCheck({ ...base, equity: null, notional: 10_000 })
  assert.equal(unknown.verdict, 'unknown-equity')
  assert.equal(unknown.suggestedNotional, null)
})

t('risk budget shares respect lot size and risk percent', () => {
  const r = riskBudgetShares({ equity: 1_000_000, riskPct: 0.01, entry: 100, stopPct: 0.08, lot: 100 })
  assert.equal(r.budget, 10_000)
  assert.equal(r.perShare, 8)
  assert.equal(r.shares, 1200)
  assert.equal(r.actualRisk, 9_600)
  assert.equal(riskBudgetShares({ equity: 0, entry: 100 }), null)
})

t('token audience distinguishes live, paper and unknown tokens', () => {
  const jwt = (payload) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`
  assert.equal(tokenAudience({ accessToken: jwt({ ac: 'lb', ik: 'lb_1' }) }).kind, 'live')
  assert.equal(tokenAudience({ accessToken: jwt({ ac: 'lb_papertrading', ik: 'lb_papertrading_1' }) }).kind, 'paper')
  assert.equal(tokenAudience({ accessToken: jwt({ ac: 'something-else' }) }).kind, 'unknown')
  assert.equal(tokenAudience({ accessToken: 'not-a-jwt' }).kind, 'unknown')
  assert.equal(tokenAudience(null).kind, 'unknown')
})

t('legacy runMode/debug keys are ignored by the three-state config', () => {
  // The state machine has exactly three states; there is no debug override.
  assert.equal(normalizeConfig({ runMode: 'debug', mode: 'live' }).mode, 'live')
  assert.equal(normalizeConfig({ debug: true, mode: 'live' }).mode, 'live')
  assert.equal(normalizeConfig({ runMode: 'debug', mode: 'paper' }).mode, 'paper')
  // Unknown mode strings still fail closed to local paper.
  assert.equal(normalizeConfig({ mode: 'prod' }).mode, 'paper')
  assert.equal(normalizeConfig({ mode: 'broker_paper' }).mode, 'paper')
})

t('state machine caps local paper and live, leaves broker paper unlimited', () => {
  const paper = modeState('paper')
  const live = modeState('live')
  const broker = modeState('broker-paper')
  assert.equal(paper.id, 'paper')
  assert.equal(paper.mode, 'paper')
  assert.equal(paper.limits, true)
  assert.equal(live.id, 'live')
  assert.equal(live.mode, 'live')
  assert.equal(live.limits, true)
  assert.equal(broker.id, 'broker-paper')
  assert.equal(broker.mode, 'broker-paper')
  assert.equal(broker.limits, false)
  assert.equal(broker.live, false)
  assert.equal(isBrokerMode(broker), true)
  assert.equal(isBrokerMode(live), true)
  assert.equal(isBrokerMode(paper), false)
  assert.equal(transition(paper, 'live').state.id, 'live')
  assert.equal(transition(paper, 'broker-paper').state.id, 'broker-paper')
  assert.equal(transition(live, 'paper').state.id, 'paper')
  assert.equal(transition(live, 'broker-paper').state.id, 'broker-paper')
  assert.equal(transition(broker, 'live').state.id, 'live')
  assert.equal(transition(paper, 'paper').changed, false)
})

t('broker-paper is a distinct ticket mode', () => {
  const ticket = createTicket({
    role: 'short',
    fields: { symbol: 'NVDA.US', side: 'Buy', quantity: 1, orderType: 'LO', price: 100, notional: 100 },
    thesis: '测试长桥模拟盘票据不能被实盘或插件模拟盘执行。',
    snapshot: { price: 100, at: hkAfternoon },
    mode: 'broker-paper',
  })
  assert.equal(ticket.mode, 'broker-paper')
  assert.equal(ticketModeMismatch(ticket, 'live').code, 'MODE_CHANGED')
  assert.equal(ticketModeMismatch(ticket, 'paper').code, 'MODE_CHANGED')
  assert.equal(ticketModeMismatch(ticket, 'broker-paper'), null)
})

t('normalizeConfig accepts broker-paper and keeps typo on local paper', () => {
  assert.equal(normalizeConfig({ mode: 'broker-paper' }).mode, 'broker-paper')
  assert.equal(normalizeConfig({ mode: 'broker_paper' }).mode, 'paper')
})

t('unlimited bypasses money/count caps but keeps structural checks', () => {
  const open = sessionState('HK', hkAfternoon)
  const ctx = {
    ...baseCtx,
    now: hkAfternoon,
    session: open,
    config: { ...cfg, maxOrderNotional: 1000, maxDailyOrders: 1, maxDailyNotional: 1000 },
    dailyCount: 99,
    dailyNotional: 9_000_000,
    poolAvailable: 0,
    recentOrders: [{ fingerprint: 'same', at: hkAfternoon }],
    unlimited: true,
  }
  const input = { symbol: '700.HK', side: 'buy', quantity: 1000, orderType: 'LO', price: 500 }
  const out = validateOrder(input, ctx)
  assert.equal(out.ok, true, out.code)
  // A 10x price typo is still a typo even when unlimited.
  const typo = validateOrder({ ...input, price: 10000 }, ctx)
  assert.equal(typo.code, 'BAD_PRICE_BAND')
  // Without the flag the same order is blocked by the first cap.
  assert.equal(validateOrder(input, { ...ctx, unlimited: false }).ok, false)
})

t('unlimited bypasses pipeline caps and pool directives', () => {
  const pipeline = {
    id: 'PL000001', name: 'debug', pool: 'short', currency: 'HKD', markets: ['HK'],
    symbols: ['700.HK'], caps: { maxNotional: 1, maxOrderNotional: 1, maxDailyOrders: 1, maxDailyNotional: 1, maxPositions: 0 },
  }
  const order = { symbol: '700.HK', side: 'Buy', quantity: 1000, price: 500, currency: 'HKD' }
  const tight = checkPipeline({
    pipeline, order, quote: { lastDone: 500 }, paperState: {}, pendingTickets: [],
    daily: { count: 99, notional: 9_000_000 }, mode: 'paper',
  })
  assert.equal(tight.ok, false)
  const loose = checkPipeline({
    pipeline, order, quote: { lastDone: 500 }, paperState: {}, pendingTickets: [],
    daily: { count: 99, notional: 9_000_000 }, mode: 'paper', unlimited: true,
  })
  assert.equal(loose.ok, true, loose.code)
  // Whitelist remains a direction rule, not a money cap.
  const blocked = checkPipeline({
    pipeline, order: { ...order, symbol: '9988.HK' }, quote: { lastDone: 100 }, paperState: {}, pendingTickets: [],
    daily: { count: 0, notional: 0 }, mode: 'paper', unlimited: true,
  })
  assert.equal(blocked.code, 'DIRECTION_BLOCKED')

  const state = { directives: { short: { focus: ['700.HK'], maxNewPositions: 0 } } }
  assert.equal(checkDirectives(state, { role: 'short', symbol: 'AAPL.US', openCount: 9 }).code, 'FOCUS_MISMATCH')
  assert.equal(checkDirectives(state, { role: 'short', symbol: 'AAPL.US', openCount: 9, unlimited: true }).ok, true)
})

console.log(n, 'gates verified')