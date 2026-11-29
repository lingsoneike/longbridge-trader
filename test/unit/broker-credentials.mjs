import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createBrokerCredentials } from '../../lib/broker-credentials.js'

const s = suite('broker-credentials')

function make(overrides = {}) {
  const seen = { resolvedFor: [], files: [] }
  const paperCreds = { appKey: 'k', appSecret: 's', accessToken: 'paper-token' }
  const liveCreds = { appKey: 'k', appSecret: 's', accessToken: 'live-token' }
  const base = {
    ctx: { cfg: true },
    settings: { paperCredentialsFile: null },
    readCredentialsFile: (file) => {
      seen.files.push(file)
      return file === 'paper.json' ? { creds: paperCreds } : null
    },
    resolveCredentials: async () => ({ creds: liveCreds, missing: [] }),
    tokenAudience: (creds) => ({ kind: creds.accessToken === 'paper-token' ? 'paper' : 'live' }),
    contexts: (creds) => ({ trade: { who: creds.accessToken } }),
    withTimeout: async (promise) => promise,
    ...overrides,
  }
  return { seen, base, paperCreds, liveCreds }
}

s.test('requireCredentials explains which credential fields are missing', async () => {
  const { base } = make({ resolveCredentials: async () => ({ creds: null, missing: ['appKey', 'accessToken'] }) })
  const c = createBrokerCredentials(base)
  await assert.rejects(() => c.requireCredentials(), (error) => {
    assert.match(error.message, /尚未配置长桥 OpenAPI 凭证/)
    assert.match(error.message, /- appKey\n- accessToken/)
    assert.match(error.message, /openapi\.json/)
    return true
  })
})

s.test('requireCredentials returns the resolved live token', async () => {
  const { base, liveCreds } = make()
  const c = createBrokerCredentials(base)
  assert.deepEqual(await c.requireCredentials(), liveCreds)
})

s.test('paperCredentials prefers a separate file when it holds a paper token', async () => {
  const { base, paperCreds } = make({ settings: { paperCredentialsFile: 'paper.json' } })
  const c = createBrokerCredentials(base)
  const got = await c.paperCredentials()
  assert.deepEqual(got, { creds: paperCreds })
})

s.test('paperCredentials refuses a live token in the paper file and falls back only to a paper token', async () => {
  const { base } = make({
    settings: { paperCredentialsFile: 'live.json' },
    readCredentialsFile: () => ({ creds: { accessToken: 'live-token' } }),
  })
  const c = createBrokerCredentials(base)
  assert.equal(await c.paperCredentials(), null)
})

s.test('paperCredentials accepts the resolved token when it is already a paper token', async () => {
  const { base, paperCreds } = make({ resolveCredentials: async () => ({ creds: paperCreds }) })
  const c = createBrokerCredentials(base)
  assert.deepEqual(await c.paperCredentials(), { creds: paperCreds })
})

s.test('brokerPaperAccount returns the paper trade context and rejects anything else', async () => {
  const { base, paperCreds } = make()
  const c = createBrokerCredentials(base)
  assert.deepEqual(await c.brokerPaperAccount({ creds: paperCreds }), {
    creds: paperCreds,
    trade: { who: 'paper-token' },
  })
  await assert.rejects(
    () => c.brokerPaperAccount({ creds: { accessToken: 'live-token' } }),
    /\[PAPER_TOKEN_REQUIRED\] 当前凭证不是长桥模拟盘 token/,
  )
  await assert.rejects(() => c.brokerPaperAccount(null), /\[PAPER_TOKEN_REQUIRED\] 长桥模拟盘需要 OpenAPI 模拟盘凭证/)
})

await s.run()
