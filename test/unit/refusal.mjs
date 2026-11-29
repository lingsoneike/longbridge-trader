// White-box tests for lib/refusal.js: `[CODE] message` splitting.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { splitRefusal } from '../../lib/refusal.js'

const s = suite('refusal')

s.test('a clean result is ok with no code', () => {
  assert.deepEqual(splitRefusal('', 'FALLBACK'), { ok: true, code: null, reason: null })
  assert.deepEqual(splitRefusal(null, 'FALLBACK'), { ok: true, code: null, reason: null })
})

s.test('a bracketed code is extracted and the message trimmed', () => {
  assert.deepEqual(splitRefusal('  [MAX_POSITIONS] 已满  ', 'X'), {
    ok: false, code: 'MAX_POSITIONS', reason: '已满',
  })
})

s.test('an uncoded refusal uses the fallback and keeps the text', () => {
  assert.deepEqual(splitRefusal(' 随便拒绝 ', 'FALLBACK'), {
    ok: false, code: 'FALLBACK', reason: '随便拒绝',
  })
})

await s.run()
