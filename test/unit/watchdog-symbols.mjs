// White-box tests for lib/watchdog-symbols.js: which symbols a pass quotes.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { watchdogSymbols } from '../../lib/watchdog-symbols.js'

const s = suite('watchdog-symbols')

s.test('paper mode quotes positions and resting orders', () => {
  const list = watchdogSymbols({
    mode: 'paper',
    positions: [{ symbol: '700.HK' }],
    openOrders: [{ symbol: '9988.HK' }],
  })
  assert.deepEqual(list, ['700.HK', '9988.HK'])
})

s.test('broker modes ignore the shadow paper book', () => {
  const list = watchdogSymbols({
    mode: 'live',
    positions: [{ symbol: '700.HK' }],
    openOrders: [{ symbol: '9988.HK' }],
    extraPositions: [{ symbol: 'AAPL.US' }],
  })
  assert.deepEqual(list, ['AAPL.US'])
})

s.test('focus lists are uppercased, deduped and bounded', () => {
  const focus = Array.from({ length: 50 }, (_, i) => `x${i}.us`)
  const list = watchdogSymbols({
    mode: 'paper',
    focusLists: [['700.hk'], focus, null],
    extraPositions: [{ symbol: '700.HK' }],
  })
  assert.equal(list[0], '700.HK')
  assert.equal(list.filter((s) => s === '700.HK').length, 1)
  assert.equal(list.length, 40)
  assert.equal(list[1], 'X0.US')
})

s.test('empty input gives an empty list', () => {
  assert.deepEqual(watchdogSymbols({ mode: 'paper' }), [])
})

await s.run()
