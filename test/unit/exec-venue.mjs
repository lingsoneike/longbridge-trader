import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createExecVenue } from '../../lib/exec-venue.js'

const ok = (over = {}) => ({
  paperOnlyRefusal: () => null,
  ticketModeMismatch: () => null,
  ticketVenues: () => ({ shadow: false, shadowBroker: false, brokerVenue: false, liveLike: false }),
  paperCredentials: async () => ({ creds: { kind: 'paper' } }),
  brokerPaperAccount: async () => ({ creds: { kind: 'paper' } }),
  requireCredentials: async () => ({ kind: 'live' }),
  credentials: async () => ({ creds: { kind: 'paper' } }),
  tokenAudience: (creds) => ({ kind: creds?.kind || 'paper' }),
  tokenAudienceMessage: () => null,
  effectiveMode: () => 'paper',
  limitsEnforced: () => true,
  paperOnly: false,
  ...over,
})

const pending = { fields: { symbol: '700.HK' } }

const s = suite('exec-venue')
s.test('createExecVenue refuses to build without its collaborators', () => {
  assert.throws(() => createExecVenue({}), /paperOnlyRefusal/)
})

s.test('paper-only mode blocks execution with the shared message', async () => {
  const resolve = createExecVenue(ok({ paperOnlyRefusal: () => '[PAPER_ONLY] 已锁定模拟盘。' }))
  await assert.rejects(() => resolve(pending), /PAPER_ONLY/)
})

s.test('a mode mismatch refuses before any credential is read', async () => {
  let read = 0
  const resolve = createExecVenue(
    ok({
      ticketModeMismatch: () => ({ code: 'MODE_MISMATCH', message: '票据是 paper 的。' }),
      requireCredentials: async () => {
        read += 1
        return { kind: 'live' }
      },
    }),
  )
  await assert.rejects(() => resolve(pending), /\[MODE_MISMATCH\]/)
  assert.equal(read, 0)
})

s.test('live needs live credentials; a missing credential surfaces as-is', async () => {
  const resolve = createExecVenue(
    ok({
      effectiveMode: () => 'live',
      ticketVenues: () => ({ shadow: false, shadowBroker: false, brokerVenue: false, liveLike: true }),
      requireCredentials: async () => {
        throw new Error('[CREDENTIALS_MISSING] 没有实盘凭证。')
      },
    }),
  )
  await assert.rejects(() => resolve(pending), /CREDENTIALS_MISSING/)
})

s.test('a shadow ticket onto the paper account without paper creds is PAPER_TOKEN_REQUIRED', async () => {
  const resolve = createExecVenue(
    ok({
      effectiveMode: () => 'live',
      ticketVenues: () => ({ shadow: true, shadowBroker: true, brokerVenue: true, liveLike: true }),
      paperCredentials: async () => null,
    }),
  )
  await assert.rejects(() => resolve(pending), /\[PAPER_TOKEN_REQUIRED\]/)
})

s.test('broker-paper resolves paper credentials and keeps the captured mode', async () => {
  let modeCalls = 0
  const resolve = createExecVenue(
    ok({
      effectiveMode: () => {
        modeCalls += 1
        return 'broker-paper'
      },
      ticketVenues: () => ({ shadow: false, shadowBroker: false, brokerVenue: true, liveLike: true }),
      brokerPaperAccount: async () => ({ creds: { kind: 'paper' } }),
    }),
  )
  const out = await resolve(pending)
  assert.equal(modeCalls, 1)
  assert.equal(out.mode, 'broker-paper')
  assert.equal(out.brokerVenue, true)
  assert.equal(out.creds.kind, 'paper')
})

s.test('a paper token in live mode is refused by the audience check', async () => {
  const resolve = createExecVenue(
    ok({
      effectiveMode: () => 'live',
      ticketVenues: () => ({ shadow: false, shadowBroker: false, brokerVenue: false, liveLike: true }),
      requireCredentials: async () => ({ kind: 'paper' }),
      tokenAudience: (creds) => ({ kind: creds.kind }),
      tokenAudienceMessage: ({ kind }) => (kind === 'paper' ? '[PAPER_TOKEN] 模拟盘 token 不能做实盘。' : null),
    }),
  )
  await assert.rejects(() => resolve(pending), /\[PAPER_TOKEN\]/)
})

s.test('paper mode still returns the captured venue object', async () => {
  const resolve = createExecVenue(ok())
  const out = await resolve(pending)
  assert.deepEqual(
    { mode: out.mode, broker: out.broker, enforce: out.enforceLimits, liveLike: out.liveLike },
    { mode: 'paper', broker: false, enforce: true, liveLike: false },
  )
})

await s.run()
