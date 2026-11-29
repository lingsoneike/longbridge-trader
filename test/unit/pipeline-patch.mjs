import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { pipelinePatch, pipelineLimitWarning } from '../../lib/pipeline-patch.js'

const s = suite('pipeline-patch')

s.test('keeps only the patchable fields', () => {
  const clean = pipelinePatch({
    name: '新名字',
    caps: { maxNotional: 1000 },
    symbols: ['700.HK'],
    capital: 999,
    pool: 'long',
    createdBy: 'x',
  })
  assert.deepEqual(Object.keys(clean).sort(), ['caps', 'name', 'symbols'])
  assert.equal(clean.capital, undefined)
})

s.test('empty or junk patch becomes {}', () => {
  assert.deepEqual(pipelinePatch(null), {})
  assert.deepEqual(pipelinePatch(undefined), {})
  assert.deepEqual(pipelinePatch('nope'), {})
  assert.deepEqual(pipelinePatch({}), {})
})

s.test('an over-limit view produces the warning with money() formatting', () => {
  const money = (value, currency) => `${Number(value).toFixed(2)} ${currency}`
  const warning = pipelineLimitWarning({
    view: { exposure: { marketValue: 1200, restingNotional: 300 }, caps: { maxNotional: 1000 }, currency: 'HKD' },
    money,
  })
  assert.equal(typeof warning, 'string')
  assert.match(warning, /1500\.00 HKD/)
  assert.match(warning, /1000\.00 HKD/)
  assert.match(warning, /不会强平/)
})

s.test('at or below the cap has no warning', () => {
  const money = (value) => String(value)
  assert.equal(
    pipelineLimitWarning({
      view: { exposure: { marketValue: 500, restingNotional: 500 }, caps: { maxNotional: 1000 } },
      money,
    }),
    null,
  )
  assert.equal(pipelineLimitWarning({ view: { exposure: {}, caps: { maxNotional: 0 } }, money }), null)
})

await s.run()
