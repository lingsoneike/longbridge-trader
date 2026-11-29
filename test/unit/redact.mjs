// White-box suite for lib/redact.js — credentials must not reach logs.
//
// The plugin handles an app key/secret, an access token, a crew token and a
// DPAPI-sealed credential file. Audit lines and thrown errors are the two easy
// leaks: they stringify whatever object they were handed. These checks pin both
// the shape-based text redaction and the key-based deep redaction, plus the
// audit() wire-up.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { redactText, redactValue, isSensitiveKey } from '../../lib/redact.js'
import { audit } from '../../lib/format.js'
import { suite } from './_harness.mjs'

const s = suite('redact')

s.test('redactText: Bearer tokens and credential query parameters are masked', () => {
  const token = 'a1b2c3d4e5f6g7h8'
  assert.equal(redactText(`Authorization: Bearer ${token}`).includes(token), false)
  assert.match(redactText(`Authorization: Bearer ${token}`), /Bearer \*\*\*/)
  const url = `https://api.example.com/x?app_key=abc123&access_token=${token}&symbol=700.HK`
  const cleaned = redactText(url)
  assert.ok(!cleaned.includes('abc123'))
  assert.ok(!cleaned.includes(token))
  assert.match(cleaned, /symbol=700\.HK/)
})

s.test('redactText: URL userinfo and JWT-shaped values are masked', () => {
  assert.equal(redactText('https://user:pa55w0rd@host/path').includes('pa55w0rd'), false)
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'
  assert.equal(redactText(`token=${jwt}`).includes(jwt), false)
  assert.equal(redactText('sk-abcdefghijklmnop').includes('abcdefghijklmnop'), false)
})

s.test('redactValue: sensitive keys are replaced at any depth', () => {
  const input = {
    event: 'order.submitted',
    appKey: 'KEY123',
    appSecret: 'SECRET123',
    nested: { accessToken: 'TOKEN123', token: 'T123', password: 'p' },
    list: [{ secret: 'S1' }, { symbol: '700.HK' }],
  }
  const out = redactValue(input)
  assert.equal(out.event, 'order.submitted')
  assert.equal(out.appKey, '***')
  assert.equal(out.appSecret, '***')
  assert.equal(out.nested.accessToken, '***')
  assert.equal(out.nested.token, '***')
  assert.equal(out.nested.password, '***')
  assert.equal(out.list[0].secret, '***')
  assert.equal(out.list[1].symbol, '700.HK')
  assert.ok(isSensitiveKey('accessToken'))
  assert.ok(isSensitiveKey('APP_SECRET'))
  assert.ok(!isSensitiveKey('symbol'))
})

s.test('redactValue: cycles and depth are bounded instead of throwing', () => {
  const cyclic = { symbol: '700.HK' }
  cyclic.self = cyclic
  const out = redactValue(cyclic)
  assert.equal(out.symbol, '700.HK')
  assert.ok(out.self)
  let deep = { v: 1 }
  for (let i = 0; i < 20; i += 1) deep = { next: deep }
  assert.doesNotThrow(() => JSON.stringify(redactValue(deep)))
})

s.test('audit: a written line never contains a credential value', () => {
  const file = join(s.dir(), 'audit.log')
  audit(file, {
    event: 'credential.resolved',
    source: 'vault',
    appKey: 'KEY-SHOULD-NOT-APPEAR',
    appSecret: 'SECRET-SHOULD-NOT-APPEAR',
    note: 'Bearer abcdef123456',
  })
  const line = readFileSync(file, 'utf8')
  assert.ok(!line.includes('KEY-SHOULD-NOT-APPEAR'))
  assert.ok(!line.includes('SECRET-SHOULD-NOT-APPEAR'))
  assert.ok(!line.includes('abcdef123456'))
  assert.match(line, /credential\.resolved/)
})

await s.run()
