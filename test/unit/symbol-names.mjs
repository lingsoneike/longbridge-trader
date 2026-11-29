import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createSymbolNames } from '../../lib/symbol-names.js'

const s = suite('symbol-names')

function make(overrides = {}) {
  const calls = []
  const nameOf = createSymbolNames({
    cache: new Map(),
    cliReady: () => true,
    cliStatic: (symbols) => {
      calls.push(symbols)
      return Object.fromEntries(symbols.filter((s) => s !== 'BAD.HK').map((s) => [s, { name: `N-${s}` }]))
    },
    timeoutMs: 8000,
    binary: '/bin/lb',
    ...overrides,
  })
  return { nameOf, calls }
}

s.test('symbols are trimmed, upper-cased and de-duplicated', async () => {
  const { nameOf, calls } = make()
  const out = await nameOf(['700.hk ', '700.HK', '', null])
  assert.deepEqual(calls, [['700.HK']])
  assert.equal(out.get('700.HK'), 'N-700.HK')
})

s.test('cache hits skip the CLI entirely', async () => {
  const cache = new Map([['700.HK', 'Tencent']])
  const { nameOf, calls } = make({ cache })
  const out = await nameOf(['700.HK'])
  assert.deepEqual(calls, [])
  assert.equal(out.get('700.HK'), 'Tencent')
})

s.test('a symbol the CLI does not know caches null', async () => {
  const { nameOf, calls } = make()
  const out = await nameOf(['BAD.HK'])
  assert.equal(out.get('BAD.HK'), null)
  assert.equal(calls.length, 1)
  await nameOf(['BAD.HK'])
  assert.equal(calls.length, 1, 'null is an answer, not a miss')
})

s.test('a failed CLI read leaves the caller with no names', async () => {
  const { nameOf } = make({
    cliStatic: () => {
      throw new Error('down')
    },
  })
  assert.equal((await nameOf(['700.HK'])).size, 0)
})

s.test('no CLI means no lookup at all', async () => {
  const { nameOf, calls } = make({ cliReady: () => false })
  assert.equal((await nameOf(['700.HK'])).size, 0)
  assert.deepEqual(calls, [])
})

s.test('only the first twenty names are requested per batch', async () => {
  const { nameOf, calls } = make()
  const many = Array.from({ length: 25 }, (_, i) => `S${i}.HK`)
  await nameOf(many)
  assert.equal(calls[0].length, 20)
})

await s.run()
