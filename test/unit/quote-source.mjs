// White-box tests for lib/quote-source.js: one label per quote source.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { sourceLabel } from '../../lib/quote-source.js'

const s = suite('quote-source')

s.test('empty or missing maps say 未知', () => {
  assert.equal(sourceLabel(null), '未知')
  assert.equal(sourceLabel({}), '未知')
  assert.equal(sourceLabel(undefined), '未知')
})

s.test('cli, feed and OpenAPI rows get distinct labels', () => {
  assert.equal(sourceLabel({ AAPL: { source: 'cli' } }), '长桥 CLI（本机已登录）')
  assert.equal(sourceLabel({ AAPL: { source: 'public' } }), '腾讯公开行情（免凭据，可能延迟）')
  assert.equal(sourceLabel({ AAPL: { source: 'openapi' } }), '长桥 OpenAPI')
  assert.equal(sourceLabel({ AAPL: {} }), '长桥 OpenAPI', 'an unlabelled row is the SDK path')
})

s.test('only the first row decides the label', () => {
  assert.equal(sourceLabel({ A: { source: 'cli' }, B: { source: 'feed' } }), '长桥 CLI（本机已登录）')
})

await s.run()
