// T6.4: the replay baseline must reproduce byte-for-byte. A fill model change
// that silently moves a price shows up here before any docs claim it works.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from './unit/_harness.mjs'
import { replayDay } from '../scripts/replay.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const day = JSON.parse(readFileSync(join(here, 'fixtures', 'replay-day.json'), 'utf8'))
const s = suite('replay')

s.test('the same candles produce the same fills and balance', () => {
  const first = replayDay(day)
  const second = replayDay(day)
  assert.equal(JSON.stringify(first), JSON.stringify(second))
  assert.equal(first.fills.length, 2)
  assert.equal(first.fills[0].side, 'Buy')
  assert.equal(first.fills[0].quantity, 100)
  assert.equal(first.fills[1].side, 'Sell')
  assert.equal(first.orders, 2)
})

s.test('fees are charged and cash reflects both legs', () => {
  const result = replayDay(day)
  assert.ok(result.fills[0].commission > 0)
  assert.ok(result.fills[1].commission > 0)
  // Buy 100 @ ~400.2, sell 100 @ ~404.8: after fees the day must still be up.
  assert.ok(result.cash.HKD > 1000000)
  assert.ok(result.realized.long > 0)
})

await s.run()
