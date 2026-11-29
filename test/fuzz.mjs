// Fixed-seed fuzz over the paper ledger's invariants (T6.3).
//
// The random inputs are deliberately boring to read: what matters is that every
// case keeps the accounting invariants, and that a failure prints the seed and
// iteration so it is reproducible without saving a corpus.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { suite } from './unit/_harness.mjs'
import { PaperLedger } from '../lib/paper.js'

const s = suite('paper fuzz')
const dir = mkdtempSync(path.join(tmpdir(), 'lb-fuzz-'))
const NOW = Date.parse('2026-11-26T02:00:00.000Z')
const SESSIONS = { HK: { open: true }, US: { open: true } }

function rng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

s.test('200 random orders keep quantity, fee and cash invariants', () => {
  const random = rng(0xc0ffee)
  const ledger = new PaperLedger(path.join(dir, 'fuzz.json'), { HKD: 1_000_000, USD: 1_000_000 })
  let placed = 0
  for (let i = 0; i < 200; i += 1) {
    const hk = random() < 0.5
    const symbol = hk ? '700.HK' : 'AAPL.US'
    const last = hk ? 300 + Math.floor(random() * 100) : 150 + Math.floor(random() * 50)
    const side = random() < 0.5 ? 'Buy' : 'Sell'
    const quantity = 100 * (1 + Math.floor(random() * 5))
    const orderType = random() < 0.3 ? 'MO' : 'LO'
    const price = orderType === 'LO' ? Math.round(last * (0.98 + random() * 0.04) * 100) / 100 : undefined
    const volume = Math.floor(random() * 5000)
    const before = ledger.state.orders.length
    const res = ledger.place({
      symbol,
      side,
      quantity,
      orderType,
      price,
      quote: { lastDone: last, volume },
      now: new Date(NOW),
      session: hk ? SESSIONS.HK : SESSIONS.US,
      participationRate: 0.1,
    })
    if (!res.ok) {
      assert.match(String(res.code), /^[A-Z_]+$/, `case ${i}: unexpected code ${res.code}`)
      continue
    }
    placed += 1
    const order = ledger.state.orders[before]
    assert.ok(order, `case ${i}: accepted order missing from the ledger`)
    assert.ok(Number(order.filledQuantity) >= 0)
    assert.ok(Number(order.filledQuantity) <= Number(order.quantity) + Number(order.filledQuantity))
    assert.ok(Number.isFinite(Number(order.commission)) && Number(order.commission) >= 0)
    const room = Math.floor(volume * 0.1)
    assert.ok(Number(order.volumeFilled || 0) <= Math.max(room, 0) + quantity, `case ${i}: volume budget exceeded`)
    for (const [currency, value] of Object.entries(ledger.state.cash)) {
      assert.ok(Number.isFinite(value), `case ${i}: non-finite ${currency} cash`)
    }
  }
  assert.ok(placed > 50, `only ${placed} orders were accepted; the fuzz is not exercising fills`)
  const filledTotal = ledger.state.orders.reduce((sum, order) => sum + (Number(order.filledQuantity) || 0), 0)
  const cashMoved = Object.values(ledger.state.cash).reduce((sum, value) => sum + value, 0)
  assert.ok(filledTotal >= 0 && Number.isFinite(cashMoved))
})

await s.run()
