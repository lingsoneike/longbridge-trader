// Read-only evidence checks for the offline paper-team continuity child.
// This module never writes the team database or the paper ledger.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export { assert }

export const MINUTE = 60_000
export const DAYS = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07']
export const SLOT_MINUTES = [570, 600, 630, 660, 690, 780, 810, 840, 870, 900, 930]
export const SETTLEMENT = { gross: -10, fees: 29.5, net: -39.5, cash: 999960.5 }
export const BUY_FEES = 14.75
export const SELL_FEES = 14.75

export function slotTime(date, minute, extraMs = 0) {
  const hh = String(Math.floor(minute / 60)).padStart(2, '0')
  const mm = String(minute % 60).padStart(2, '0')
  return Date.parse(`${date}T${hh}:${mm}:00+08:00`) + extraMs
}

export function slotId(pipeline, date, minute) {
  return `${pipeline}:${date}:${minute}`
}

export function readPaper(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

export function readTeam(stateFile) {
  const db = new DatabaseSync(`${stateFile}.teams.sqlite`, { readOnly: true })
  try {
    const rows = sql => db.prepare(sql).all().map(row => ({ ...row }))
    const cycles = rows('SELECT * FROM team_cycles ORDER BY fence')
    const events = rows('SELECT * FROM team_events ORDER BY id').map(row => ({
      ...row,
      detail: row.detail === null || row.detail === undefined ? null : JSON.parse(row.detail),
    }))
    return {
      cycles,
      events,
      intents: rows('SELECT * FROM execution_intents ORDER BY createdAt, ticketKey'),
      tickets: rows('SELECT * FROM cycle_tickets ORDER BY ticketKey'),
      config: rows('SELECT * FROM team_config ORDER BY pipeline'),
      details: rows('SELECT * FROM team_intent_details ORDER BY ticketKey'),
    }
  } finally {
    db.close()
  }
}

export function assertClock(cycle, expected) {
  assert.equal(cycle.pipeline, expected.pipeline)
  assert.equal(cycle.digest, expected.digest)
  assert.equal(cycle.slot, expected.slot)
  assert.equal(cycle.startedAt, expected.startedAt)
  assert.equal(cycle.endAt, expected.endAt)
  assert.equal(cycle.leaseUntil, expected.leaseUntil)
}

export function assertDone(cycle, expected) {
  assert.equal(cycle.state, 'done')
  assert.equal(cycle.reason, expected.reason)
  assert.equal(cycle.finishedAt, expected.finishedAt)
}

export function assertPaperSettlement(paper) {
  assert.equal(paper.orders.length, 2)
  const [buy, sell] = paper.orders
  assert.equal(buy.side, 'Buy')
  assert.equal(sell.side, 'Sell')
  assert.equal(buy.symbol, '9988.HK')
  assert.equal(sell.symbol, '9988.HK')
  assert.equal(buy.quantity, 100)
  assert.equal(sell.quantity, 100)
  assert.equal(buy.avgFillPrice, 88.2)
  assert.equal(sell.avgFillPrice, 88.1)
  assert.equal(buy.fees.total, BUY_FEES)
  assert.equal(sell.fees.total, SELL_FEES)
  // Paper accounting accumulates quantity * price in floating point; compare
  // the realized result to well below one cent instead of exact binary equality.
  assert.ok(Number.isFinite(sell.realizedPnl) && Math.abs(sell.realizedPnl - (-39.5)) < 1e-8,
    `sell.realizedPnl ${sell.realizedPnl} must equal -39.5 within 1e-8`)
  assert.equal(paper.cash.HKD, SETTLEMENT.cash)
  assert.deepEqual(Object.keys(paper.positions), [])
  assert.deepEqual(Object.keys(paper.shorts), [])
  assert.equal(paper.orders.reduce((sum, order) => sum + (order.side === 'Buy' ? -1 : 1) * order.avgFillPrice * order.quantity, 0), SETTLEMENT.gross)
  assert.equal(paper.orders.reduce((sum, order) => sum + order.fees.total, 0), SETTLEMENT.fees)
}

export function assertFridayPaper(paper) {
  assert.equal(paper.orders.length, 1)
  const [buy] = paper.orders
  assert.equal(buy.side, 'Buy')
  assert.equal(buy.symbol, '9988.HK')
  assert.equal(buy.quantity, 100)
  assert.equal(buy.avgFillPrice, 88.2)
  assert.equal(buy.fees.total, BUY_FEES)
  assert.equal(paper.cash.HKD, 991165.25)
  assert.equal(paper.positions['9988.HK'].quantity, 100)
  assert.equal(paper.positions['9988.HK'].pipeline, 'PL000001')
  assert.deepEqual(Object.keys(paper.shorts), [])
}

export function assertLedgerClean(paper) {
  assert.deepEqual(paper.orders, [])
  assert.deepEqual(paper.adjustments || [], [])
  assert.deepEqual(Object.keys(paper.positions), [])
  assert.deepEqual(Object.keys(paper.shorts), [])
  assert.equal(paper.cash.HKD, 1_000_000)
}
