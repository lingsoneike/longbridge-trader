import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { credentialsHint } from '../../lib/credentials-hint.js'

const s = suite('credentials-hint')

s.test('lists every missing field as a bullet', () => {
  const text = credentialsHint({ missing: ['appKey', 'appSecret'] })
  const lines = text.split('\n')
  assert.equal(lines[0], '没有长桥 OpenAPI 凭证，公开行情兜底也拿不到数据。')
  assert.equal(lines[1], '- appKey')
  assert.equal(lines[2], '- appSecret')
  assert.match(lines[3], /open\.longbridge\.com/)
})

s.test('works without missing fields and tolerates a missing object', () => {
  assert.equal(credentialsHint({}).split('\n').length, 2)
  assert.equal(credentialsHint(null).split('\n').length, 2)
})

s.test('the trailing hint names lb_status and the credentials file', () => {
  const last = credentialsHint({ missing: [] }).split('\n').at(-1)
  assert.match(last, /lb_status/)
  assert.match(last, /credentialsFile/)
})

await s.run()
