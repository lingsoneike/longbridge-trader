import { suite } from './_harness.mjs'
import { clampLimit, confirmPhraseMatches } from '../../lib/tool-args.js'

const s = suite('tool-args')

s.test('clampLimit keeps each handler contract for zero and junk', () => {
  if (clampLimit(undefined) !== 20) throw new Error('missing limit')
  if (clampLimit(0) !== 20) throw new Error('orders zero means default')
  if (clampLimit(0, { zeroAsFallback: false }) !== 1) throw new Error('evidence zero means one')
  if (clampLimit(-5) !== 1) throw new Error('negative clamps to min')
  if (clampLimit(500) !== 100) throw new Error('large clamps to max')
  if (clampLimit('7') !== 7) throw new Error('numeric string')
  if (clampLimit('7.9') !== 7) throw new Error('truncates')
  if (clampLimit('abc') !== 20) throw new Error('junk falls back')
})

s.test('clampLimit honours custom bounds', () => {
  if (clampLimit(3, { fallback: 5, min: 2, max: 4 }) !== 3) throw new Error('inside')
  if (clampLimit(9, { fallback: 5, min: 2, max: 4 }) !== 4) throw new Error('max')
  if (clampLimit(1, { fallback: 5, min: 2, max: 4 }) !== 2) throw new Error('min')
})

s.test('confirmMatches is exact by default and trims for panel input', () => {
  if (!confirmPhraseMatches({ confirm: 'RESET' }, 'RESET')) throw new Error('exact')
  if (confirmPhraseMatches({ confirm: 'reset' }, 'RESET')) throw new Error('case sensitive by default')
  if (confirmPhraseMatches({}, 'RESET')) throw new Error('missing is false')
  if (!confirmPhraseMatches({ confirm: ' REBALANCE ' }, 'REBALANCE')) throw new Error('trims')
  if (confirmPhraseMatches({ confirm: ' SEAL ' }, 'SEAL', { trim: false })) throw new Error('no trim when asked')
})

s.test('confirmMatches can be case-insensitive for legacy inputs', () => {
  if (!confirmPhraseMatches({ confirm: ' live ' }, 'LIVE', { ci: true })) throw new Error('ci trims')
  if (confirmPhraseMatches({ confirm: 'livers' }, 'LIVE', { ci: true })) throw new Error('ci still exact')
})

await s.run()
