import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { proposalShadow } from '../../lib/proposal-shadow.js'

const s = suite('proposal-shadow')

s.test('a paper-mode rejection is a rejection, not a shadow ticket', async () => {
  const got = await proposalShadow({
    resolved: { ok: false, code: 'CONFIDENCE_TOO_LOW', effective: 0.3, message: 'm' },
    mode: 'paper',
    minConfidence: 0.65,
    fallbackConfidence: 0.3,
    paperCredentials: async () => ({ creds: {} }),
  })
  assert.equal(got, null)
})

s.test('live + low confidence routes to the paper account when it exists', async () => {
  const got = await proposalShadow({
    resolved: { ok: false, code: 'CONFIDENCE_TOO_LOW', effective: 0.3 },
    mode: 'live',
    minConfidence: 0.65,
    fallbackConfidence: 0.3,
    paperCredentials: async () => ({ creds: {} }),
  })
  assert.equal(got.book, 'broker-paper')
  assert.match(got.note, /实盘模式下置信度 30% 低于下限（下限 65%）/)
  assert.match(got.note, /长桥模拟盘影子单/)
  assert.match(got.note, /不需要 confirm、不占实盘额度/)
})

s.test('without a paper account the shadow is local and says why', async () => {
  const got = await proposalShadow({
    resolved: { ok: false, code: 'CONFIDENCE_UNSUPPORTED', effective: 0.4 },
    mode: 'live',
    minConfidence: 0.65,
    fallbackConfidence: 0.4,
    paperCredentials: async () => null,
  })
  assert.equal(got.book, 'paper')
  assert.match(got.note, /证据撑不到下限/)
  assert.match(got.note, /只进模拟账本、不碰券商/)
  assert.match(got.note, /无法提交到长桥模拟账户/)
})

s.test('a non-positive effective confidence cannot be shadowed', async () => {
  const got = await proposalShadow({
    resolved: { ok: false, code: 'CONFIDENCE_TOO_LOW', effective: 0 },
    mode: 'live',
    minConfidence: 0.65,
    fallbackConfidence: 0,
    paperCredentials: async () => ({ creds: {} }),
  })
  assert.equal(got, null)
})

await s.run()
