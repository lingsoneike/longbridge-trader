// White-box tests for lib/sdk.js — pure logic and failure paths only.
//
// What this suite deliberately does NOT do:
//   - talk to Longbridge (no network);
//   - assert that the DPAPI vault opens (that needs the Windows helper and is
//     covered as a degradation path in vault.mjs).
//
// Env isolation: resolveCredentials() derives $USERPROFILE/.longbridge/openapi.json
// and the vault path, so every such test points USERPROFILE/HOME at a throwaway
// directory and restores the variables in a finally.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import {
  clearContextCache,
  expandHome,
  explainError,
  getContexts,
  loadSdk,
  readCredentialsFile,
  resolveCredentials,
  tokenAudience,
} from '../../lib/sdk.js'

const s = suite('sdk')

// --- fixtures -------------------------------------------------------------

function b64url(text) {
  return Buffer.from(String(text), 'utf8').toString('base64url')
}

/** Build a three-part JWT with an arbitrary payload (the signature is never read). */
function jwt(payload) {
  return `eyJhbGciOiJub25lIn0.${b64url(JSON.stringify(payload))}.c2ln`
}

/** Run fn with a patched process.env, restoring every key even on failure. */
async function withEnv(patch, fn) {
  const saved = new Map()
  for (const key of Object.keys(patch)) saved.set(key, process.env[key])
  try {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = String(value)
    }
    return await fn()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

const CRED_ENV = {
  LONGBRIDGE_APP_KEY: undefined,
  LONGBRIDGE_APP_SECRET: undefined,
  LONGBRIDGE_ACCESS_TOKEN: undefined,
}

/** Isolated home directory plus a clean credential environment. */
async function withHome(fn) {
  const home = s.dir('lbt-sdk-home')
  return withEnv(
    {
      USERPROFILE: home,
      HOME: home,
      ...CRED_ENV,
    },
    () => fn(home),
  )
}

function writeJson(file, value) {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  return file
}

// --- tokenAudience --------------------------------------------------------

s.test('tokenAudience: a token that is not three parts is unknown', () => {
  for (const token of ['', 'abc', 'a.b', 'a.b.c.d', undefined, null]) {
    const out = tokenAudience(token === null || token === undefined ? { accessToken: token } : { accessToken: token })
    assert.deepEqual(out, { kind: 'unknown', ac: null, ik: null })
  }
  assert.deepEqual(tokenAudience(undefined), { kind: 'unknown', ac: null, ik: null })
  assert.deepEqual(tokenAudience({}), { kind: 'unknown', ac: null, ik: null })
  assert.deepEqual(tokenAudience({ accessToken: 123 }), { kind: 'unknown', ac: null, ik: null })
})

s.test('tokenAudience: undecodable payloads are unknown, not errors', () => {
  // base64url("!!!") decodes to an empty buffer -> JSON.parse('') throws.
  assert.deepEqual(tokenAudience({ accessToken: 'a.!!!.c' }), { kind: 'unknown', ac: null, ik: null })
  // Valid base64 but not JSON.
  assert.deepEqual(tokenAudience({ accessToken: `a.${b64url('not-json')}.c` }), {
    kind: 'unknown',
    ac: null,
    ik: null,
  })
  // Valid JSON that is not an object: payload?.ac is undefined.
  assert.deepEqual(tokenAudience({ accessToken: `a.${b64url('"str"')}.c` }), {
    kind: 'unknown',
    ac: null,
    ik: null,
  })
  assert.deepEqual(tokenAudience({ accessToken: `a.${b64url('null')}.c` }), {
    kind: 'unknown',
    ac: null,
    ik: null,
  })
})

s.test('tokenAudience: ac=lb_papertrading is a paper token', () => {
  const out = tokenAudience({ accessToken: jwt({ ac: 'lb_papertrading', ik: 'lb_papertrading_key' }) })
  assert.equal(out.kind, 'paper')
  assert.equal(out.ac, 'lb_papertrading')
  assert.equal(out.ik, 'lb_papertrading_key')
})

s.test('tokenAudience: a paper issuer key marks the token paper even when ac says lb', () => {
  const out = tokenAudience({ accessToken: jwt({ ac: 'lb', ik: 'lb_papertrading_abc' }) })
  assert.equal(out.kind, 'paper')
  assert.equal(out.ac, 'lb')
  assert.equal(out.ik, 'lb_papertrading_abc')
})

s.test('tokenAudience: paper matching is case-insensitive', () => {
  assert.equal(tokenAudience({ accessToken: jwt({ ac: 'LB_PaperTrading' }) }).kind, 'paper')
  assert.equal(tokenAudience({ accessToken: jwt({ ik: 'X-PaperTrading-Y' }) }).kind, 'paper')
})

s.test('tokenAudience: ac=lb alone is a live token', () => {
  const out = tokenAudience({ accessToken: jwt({ ac: 'lb', ik: 'live-key' }) })
  assert.deepEqual(out, { kind: 'live', ac: 'lb', ik: 'live-key' })
})

s.test('tokenAudience: other audiences are unknown but keep the labels', () => {
  assert.deepEqual(tokenAudience({ accessToken: jwt({ ac: 'lbx', ik: 'k' }) }), {
    kind: 'unknown',
    ac: 'lbx',
    ik: 'k',
  })
  // Non-string payload fields are stringified; empty strings become null.
  assert.deepEqual(tokenAudience({ accessToken: jwt({ ac: 123, ik: 456 }) }), {
    kind: 'unknown',
    ac: '123',
    ik: '456',
  })
  assert.deepEqual(tokenAudience({ accessToken: jwt({ ac: '', ik: '' }) }), {
    kind: 'unknown',
    ac: null,
    ik: null,
  })
  assert.deepEqual(tokenAudience({ accessToken: jwt({}) }), { kind: 'unknown', ac: null, ik: null })
})

// --- expandHome -----------------------------------------------------------

s.test('expandHome: empty input stays empty', () => {
  assert.equal(expandHome(''), '')
  assert.equal(expandHome(undefined), '')
  assert.equal(expandHome(null), '')
})

s.test('expandHome: bare ~ resolves to the home directory', async () => {
  await withEnv({ USERPROFILE: 'C:\\Users\\probe', HOME: 'C:\\Users\\probe' }, () => {
    assert.equal(expandHome('~'), 'C:\\Users\\probe')
  })
})

s.test('expandHome: ~/ and ~\\ prefixes resolve under the home directory', async () => {
  await withEnv({ USERPROFILE: 'C:\\Users\\probe', HOME: 'C:\\Users\\probe' }, () => {
    assert.equal(expandHome('~/creds.json'), join('C:\\Users\\probe', 'creds.json'))
    assert.equal(expandHome('~\\creds.json'), join('C:\\Users\\probe', 'creds.json'))
  })
})

s.test('expandHome: HOME is used when USERPROFILE is empty', async () => {
  await withEnv({ USERPROFILE: '', HOME: '/home/probe' }, () => {
    assert.equal(expandHome('~'), '/home/probe')
    assert.equal(expandHome('~/x.json'), join('/home/probe', 'x.json'))
  })
})

s.test('expandHome: explicit paths are returned untouched', () => {
  assert.equal(expandHome('C:\\tmp\\creds.json'), 'C:\\tmp\\creds.json')
  assert.equal(expandHome('relative/creds.json'), 'relative/creds.json')
  assert.equal(expandHome('/abs/creds.json'), '/abs/creds.json')
})

// --- explainError ---------------------------------------------------------

s.test('explainError: 401 OpenAPI codes ask for a new token', () => {
  assert.equal(
    explainError(new Error('request failed code=401001: unauthorized')),
    '凭证无效或已过期（OpenAPI 401001），请在长桥开发者平台重新生成 Access Token。',
  )
  assert.match(explainError(new Error('code=401999')), /凭证无效或已过期（OpenAPI 401999）/)
})

s.test('explainError: 403 OpenAPI codes are a permission problem', () => {
  assert.equal(
    explainError(new Error('code=403101 denied')),
    '凭证有效但权限不足（OpenAPI 403101），请确认该应用已开通对应市场的行情与交易权限。',
  )
})

s.test('explainError: 429 codes are rate limiting', () => {
  assert.equal(
    explainError(new Error('code=429001 too many')),
    '行情请求过于频繁（OpenAPI 429001），稍后再试，或减少一次查询的标的数量。',
  )
  assert.match(explainError(new Error('code=429999 slow down')), /行情请求过于频繁（OpenAPI 429999）/)
})

s.test('explainError: other OpenAPI codes keep the raw message', () => {
  assert.equal(
    explainError(new Error('code=500001 server broke')),
    '长桥接口返回错误（OpenAPI 500001）：code=500001 server broke',
  )
})

s.test('explainError: network failures become one retry hint', () => {
  assert.equal(
    explainError(new Error('getaddrinfo ENOTFOUND api.longbridge.com')),
    '连接长桥服务器失败：getaddrinfo ENOTFOUND api.longbridge.com。检查网络或代理设置后重试。',
  )
  assert.match(explainError(new Error('connect ETIMEDOUT 1.2.3.4')), /连接长桥服务器失败/)
  assert.match(explainError(new Error('request timeout after 8s')), /连接长桥服务器失败/)
  assert.match(explainError(new Error('connect ECONNREFUSED 127.0.0.1')), /连接长桥服务器失败/)
  assert.match(explainError(new Error('getaddrinfo EAI_AGAIN')), /连接长桥服务器失败/)
})

s.test('explainError: an error code prefix is preserved for non-OpenAPI errors', () => {
  assert.equal(explainError(Object.assign(new Error('disk on fire'), { code: 'EIO' })), 'EIO：disk on fire')
  assert.equal(explainError(new Error('plain boom')), 'plain boom')
})

s.test('explainError: strings, null and short codes fall back to the raw text', () => {
  assert.equal(explainError('boom'), 'boom')
  assert.equal(explainError(null), 'unknown error')
  assert.equal(explainError(undefined), 'unknown error')
  // The OpenAPI matcher needs exactly six digits, so a 3-digit code is not special.
  assert.equal(explainError(new Error('code=401')), 'code=401')
})

// --- readCredentialsFile --------------------------------------------------

s.test('readCredentialsFile: missing, malformed and incomplete files return null', () => {
  const dir = s.dir('lbt-sdk-creds')
  assert.equal(readCredentialsFile(join(dir, 'nope.json')), null)
  assert.equal(readCredentialsFile(''), null)
  assert.equal(readCredentialsFile(undefined), null)

  assert.equal(
    readCredentialsFile(writeJson(join(dir, 'bad.json'), '{ not json')),
    null,
  )
  assert.equal(
    readCredentialsFile(writeJson(join(dir, 'partial.json'), { appKey: 'k', appSecret: 's' })),
    null,
  )
})

s.test('readCredentialsFile: a complete file yields stringified credentials and its source', () => {
  const dir = s.dir('lbt-sdk-creds')
  const file = writeJson(join(dir, 'creds.json'), {
    appKey: 111,
    appSecret: 'secret',
    accessToken: 222,
  })
  assert.deepEqual(readCredentialsFile(file), {
    creds: { appKey: '111', appSecret: 'secret', accessToken: '222' },
    source: `file:${file}`,
  })
})

s.test('readCredentialsFile: a UTF-8 BOM does not break parsing', () => {
  const dir = s.dir('lbt-sdk-creds')
  const file = writeJson(
    join(dir, 'bom.json'),
    `\uFEFF${JSON.stringify({ appKey: 'k', appSecret: 's', accessToken: 't' })}`,
  )
  assert.deepEqual(readCredentialsFile(file).creds, { appKey: 'k', appSecret: 's', accessToken: 't' })
})

s.test('readCredentialsFile: ~ is expanded against the home directory', async () => {
  const home = s.dir('lbt-sdk-home')
  writeJson(join(home, 'openapi.json'), { appKey: 'k', appSecret: 's', accessToken: 't' })
  await withEnv({ USERPROFILE: home, HOME: home }, () => {
    const out = readCredentialsFile('~/openapi.json')
    assert.deepEqual(out.creds, { appKey: 'k', appSecret: 's', accessToken: 't' })
    assert.equal(out.source, `file:${join(home, 'openapi.json')}`)
  })
})

s.test('readCredentialsFile: a directory path is treated as unreadable', () => {
  const dir = s.dir('lbt-sdk-creds')
  assert.equal(readCredentialsFile(dir), null)
})

// --- loadSdk / getContexts ------------------------------------------------

s.test('loadSdk: the vendored SDK loads once and is cached', () => {
  const first = loadSdk()
  assert.equal(typeof first.QuoteContext?.new, 'function')
  assert.equal(typeof first.TradeContext?.new, 'function')
  assert.equal(loadSdk(), first)
})

s.test('getContexts: one credential set maps to one cached context pair', () => {
  const creds = { appKey: 'cache-key', appSecret: 's', accessToken: 'token-1' }
  const first = getContexts(creds)
  assert.match(first.key, /^[a-f0-9]{64}$/)
  for (const field of Object.keys(creds)) assert.notEqual(getContexts({ ...creds, [field]:'different' }), first)
  assert.equal(first.sdk, loadSdk())
  assert.equal(getContexts({ ...creds }), first)
  clearContextCache()
  const second = getContexts(creds)
  assert.notEqual(second, first)
  assert.equal(second.key, first.key)
  clearContextCache()
})

s.test('getContexts: quote and trade contexts are created lazily and quote is instrumented', () => {
  clearContextCache()
  const contexts = getContexts({ appKey: 'lazy-key', appSecret: 's', accessToken: 't' })
  const quote = contexts.quote
  assert.equal(quote, contexts.quote, 'the getter caches the quote context')
  assert.equal(typeof quote.quote, 'function')
  assert.equal(quote.quote.__lbWrapped, true, 'quote() is wrapped to decorate rows')
  const trade = contexts.trade
  assert.equal(trade, contexts.trade, 'the getter caches the trade context')
  clearContextCache()
})

s.test('getContexts: httpUrl and language options reach Config.fromApikey', () => {
  clearContextCache()
  const sdk = loadSdk()
  const contexts = getContexts(
    { appKey: 'opts-key', appSecret: 's', accessToken: 't' },
    { httpUrl: 'http://127.0.0.1:9', language: sdk.Language.EN },
  )
  assert.equal(contexts.quote.constructor.name, 'QuoteContext')
  clearContextCache()
})

s.test('getContexts: an SDK-invalid language option surfaces when the lazy context is built', () => {
  clearContextCache()
  const contexts = getContexts({ appKey: 'bad-lang', appSecret: 's', accessToken: 't' }, { language: 'en' })
  // Config.fromApikey throws inside the lazy getter; a second access retries and throws again.
  assert.throws(() => contexts.quote, /Language|NumberExpected|i32/)
  assert.throws(() => contexts.quote, /Language|NumberExpected|i32/)
  clearContextCache()
})

s.test('getContexts: null credentials fail in the cache key', () => {
  assert.throws(() => getContexts(null), TypeError)
})

// --- resolveCredentials ---------------------------------------------------

s.test('resolveCredentials: a credential-store record wins over file and env', async () => {
  await withHome(async (home) => {
    const file = writeJson(join(home, 'file.json'), { appKey: 'FILE', appSecret: 'F', accessToken: 'F' })
    const ctx = {
      get: (name) =>
        name === 'credentials'
          ? {
              readRecord: async (key) => {
                assert.equal(key, 'longbridge-trader/openapi')
                return { payload: { appKey: 'SVC', appSecret: 'S', accessToken: 'T' } }
              },
            }
          : undefined,
    }
    const out = await resolveCredentials(ctx, { credentialsFile: file })
    assert.deepEqual(out.creds, { appKey: 'SVC', appSecret: 'S', accessToken: 'T' })
    assert.equal(out.source, 'credential-store')
    assert.equal(out.vaultBroken, undefined)
    assert.equal(out.vaultStatus, undefined)
  })
})

s.test('resolveCredentials: the credentials service may also arrive as a ctx property', async () => {
  await withHome(async () => {
    const ctx = {
      credentials: {
        readRecord: async () => ({ payload: { appKey: 'P1', appSecret: 'P2', accessToken: 'P3' } }),
      },
    }
    const out = await resolveCredentials(ctx, undefined)
    assert.equal(out.source, 'credential-store')
    assert.deepEqual(out.creds, { appKey: 'P1', appSecret: 'P2', accessToken: 'P3' })
  })
})

s.test('resolveCredentials: a broken or incomplete store falls through to the environment', async () => {
  await withHome(async () => {
    const env = {
      LONGBRIDGE_APP_KEY: 'ENVK',
      LONGBRIDGE_APP_SECRET: 'ENVS',
      LONGBRIDGE_ACCESS_TOKEN: 'ENVT',
    }
    const throwingGet = {
      get() {
        throw new Error('service registry closed')
      },
    }
    const recordThrows = {
      get: () => ({
        readRecord: async () => {
          throw new Error('store offline')
        },
      }),
    }
    const recordEmpty = { get: () => ({ readRecord: async () => null }) }
    const recordPartial = {
      get: () => ({ readRecord: async () => ({ payload: { appKey: 'K' } }) }),
    }
    const expected = { appKey: 'ENVK', appSecret: 'ENVS', accessToken: 'ENVT' }
    for (const ctx of [throwingGet, recordThrows, recordEmpty, recordPartial]) {
      const out = await withEnv(env, () => resolveCredentials(ctx, undefined))
      assert.equal(out.source, 'env')
      assert.deepEqual(out.creds, expected)
    }
  })
})

s.test('resolveCredentials: a complete credentials file is returned with its path', async () => {
  await withHome(async (home) => {
    const file = writeJson(join(home, 'nested', 'creds.json'), {
      appKey: 'FK',
      appSecret: 'FS',
      accessToken: 'FT',
    })
    const out = await resolveCredentials(undefined, { credentialsFile: file })
    assert.deepEqual(out.creds, { appKey: 'FK', appSecret: 'FS', accessToken: 'FT' })
    assert.equal(out.source, `file:${file}`)
  })
})

s.test('resolveCredentials: ~/ in credentialsFile is expanded before reading', async () => {
  await withHome(async (home) => {
    writeJson(join(home, 'tilde.json'), { appKey: 'TK', appSecret: 'TS', accessToken: 'TT' })
    const out = await resolveCredentials(undefined, { credentialsFile: '~/tilde.json' })
    assert.equal(out.source, `file:${join(home, 'tilde.json')}`)
  })
})

s.test('resolveCredentials: the default file lives under $USERPROFILE/.longbridge', async () => {
  await withHome(async (home) => {
    const file = join(home, '.longbridge', 'openapi.json')
    writeJson(file, { appKey: 'DK', appSecret: 'DS', accessToken: 'DT' })
    const out = await resolveCredentials(undefined, undefined)
    assert.deepEqual(out.creds, { appKey: 'DK', appSecret: 'DS', accessToken: 'DT' })
    assert.equal(out.source, `file:${file}`)
  })
})

s.test('resolveCredentials: a missing file is reported, and env fills the gap', async () => {
  await withHome(async (home) => {
    const env = {
      LONGBRIDGE_APP_KEY: 'EK',
      LONGBRIDGE_APP_SECRET: 'ES',
      LONGBRIDGE_ACCESS_TOKEN: 'ET',
    }
    const out = await withEnv(env, () =>
      resolveCredentials(undefined, { credentialsFile: join(home, 'missing.json') }),
    )
    assert.equal(out.source, 'env')
    assert.deepEqual(out.creds, { appKey: 'EK', appSecret: 'ES', accessToken: 'ET' })
  })
})

s.test('resolveCredentials: malformed and incomplete files are listed in missing[]', async () => {
  await withHome(async (home) => {
    const malformed = writeJson(join(home, 'bad.json'), '{ nope')
    const incomplete = writeJson(join(home, 'partial.json'), { appKey: 'K' })
    const missingFile = join(home, 'gone.json')

    const bad = await resolveCredentials(undefined, { credentialsFile: malformed })
    assert.equal(bad.creds, null)
    assert.equal(bad.source, null)
    assert.match(bad.missing[0], /^文件 .*解析失败：/)
    assert.match(bad.missing.at(-1), /环境变量 LONGBRIDGE_APP_KEY/)

    const partial = await resolveCredentials(undefined, { credentialsFile: incomplete })
    assert.equal(partial.creds, null)
    assert.match(partial.missing[0], /^文件 .*缺少 appKey\/appSecret\/accessToken$/)

    const gone = await resolveCredentials(undefined, { credentialsFile: missingFile })
    assert.equal(gone.creds, null)
    assert.equal(gone.missing[0], `文件不存在：${missingFile}`)
  })
})

s.test('resolveCredentials: complete environment variables are the last source', async () => {
  await withHome(async (home) => {
    const env = {
      LONGBRIDGE_APP_KEY: 'EK2',
      LONGBRIDGE_APP_SECRET: 'ES2',
      LONGBRIDGE_ACCESS_TOKEN: 'ET2',
    }
    const out = await withEnv(env, () =>
      resolveCredentials(undefined, { credentialsFile: join(home, 'nope.json') }),
    )
    assert.equal(out.source, 'env')
    assert.deepEqual(out.creds, {
      appKey: 'EK2',
      appSecret: 'ES2',
      accessToken: 'ET2',
    })
  })
})

s.test('resolveCredentials: no source at all returns creds:null with both reasons', async () => {
  await withHome(async (home) => {
    const missingFile = join(home, 'nope.json')
    const out = await resolveCredentials(undefined, { credentialsFile: missingFile })
    assert.equal(out.creds, null)
    assert.equal(out.source, null)
    assert.equal(out.missing.length, 2)
    assert.equal(out.missing[0], `文件不存在：${missingFile}`)
    assert.match(out.missing[1], /环境变量 LONGBRIDGE_APP_KEY \/ LONGBRIDGE_APP_SECRET \/ LONGBRIDGE_ACCESS_TOKEN 不完整/)
  })
})

function writeBrokenVault(home) {
  const file = join(home, '.dsh', 'longbridge-trader', 'vault.json')
  writeJson(file, JSON.stringify({ v: 1 })) // no cipher -> VAULT_BROKEN
  return file
}

s.test('resolveCredentials: a broken vault degrades and keeps the vault status', async () => {
  await withHome(async (home) => {
    const vaultFile = writeBrokenVault(home)
    const out = await resolveCredentials(undefined, { credentialsFile: join(home, 'nope.json') })
    assert.equal(out.creds, null)
    assert.equal(out.vaultBroken, true)
    assert.equal(out.vaultStatus.present, true)
    assert.match(out.vaultStatus.error, /VAULT_BROKEN/)
    assert.match(out.vaultError, /缺少 cipher 字段/)
    assert.equal(out.missing.length, 2)
    assert.ok(vaultFile.endsWith('vault.json'))
  })
})

s.test('resolveCredentials: a broken vault still allows env credentials, flagged as degraded', async () => {
  await withHome(async (home) => {
    writeBrokenVault(home)
    const env = {
      LONGBRIDGE_APP_KEY: 'VK',
      LONGBRIDGE_APP_SECRET: 'VS',
      LONGBRIDGE_ACCESS_TOKEN: 'VT',
    }
    const out = await withEnv(env, () => resolveCredentials(undefined, undefined))
    assert.equal(out.source, 'env')
    assert.deepEqual(out.creds, { appKey: 'VK', appSecret: 'VS', accessToken: 'VT' })
    assert.equal(out.vaultBroken, true)
    assert.match(out.vaultError, /VAULT_BROKEN/)
  })
})

s.test('resolveCredentials: a broken vault and a working store return both facts', async () => {
  await withHome(async (home) => {
    writeBrokenVault(home)
    const ctx = {
      get: () => ({ readRecord: async () => ({ payload: { appKey: 'X', appSecret: 'Y', accessToken: 'Z' } }) }),
    }
    const out = await resolveCredentials(ctx, undefined)
    assert.equal(out.source, 'credential-store')
    assert.deepEqual(out.creds, { appKey: 'X', appSecret: 'Y', accessToken: 'Z' })
    assert.equal(out.vaultBroken, true)
  })
})

s.test('resolveCredentials: an empty credentialsFile falls back to the default file', async () => {
  await withHome(async (home) => {
    const file = join(home, '.longbridge', 'openapi.json')
    writeJson(file, { appKey: 'DK2', appSecret: 'DS2', accessToken: 'DT2' })
    const out = await resolveCredentials(undefined, { credentialsFile: '' })
    assert.equal(out.source, `file:${file}`)
  })
})

s.test('explainError: refusal codes carry one actionable next step', () => {
  const cases = [
    ['[TOOL_NOT_EXPOSED] lb_propose 未注册', /toolExposure 预设/],
    ['[PAPER_ONLY] 当前 paperOnly 开启', /关掉配置或环境变量/],
    ['[UNKNOWN_FIELD] 行情没有字段「x」', /不传 fields/],
    ['[PROTECTION_ACTIVE] STOPLOSS_GUARD', /平仓不受锁影响/],
    ['[BROKER_UNCONFIRMED] 超时没有回报', /lb_orders scope=today/],
  ]
  for (const [message, expected] of cases) {
    const text = explainError(new Error(message))
    assert.match(text, /建议：/)
    assert.match(text, expected)
  }
})

await s.run()
