// Longbridge SDK loader and connection cache.
// The native SDK is vendored under ../vendor so the bundle installs offline.
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openVault } from './vault.js'
import { redactText } from './redact.js'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))

let sdkModule = null
let sdkError = null

/** Load the vendored SDK exactly once; a failure is remembered and re-thrown with a readable reason. */
export function loadSdk() {
  if (sdkModule) return sdkModule
  if (sdkError) throw sdkError
  const vendored = path.join(here, '..', 'vendor', 'longbridge')
  const candidates = [vendored, 'longbridge']
  const failures = []
  for (const candidate of candidates) {
    try {
      const mod = candidate === 'longbridge' ? require('longbridge') : require(candidate)
      if (mod && typeof mod.QuoteContext?.new === 'function') {
        sdkModule = mod
        return mod
      }
      failures.push(`${candidate}: SDK shape unexpected`)
    } catch (error) {
      failures.push(`${candidate}: ${error?.message ?? error}`)
    }
  }
  sdkError = new Error(
    `Longbridge SDK 未能加载（${failures.join('; ')}）。插件目录下的 vendor/ 可能不完整，` +
      `或该平台没有对应的预编译二进制。`,
  )
  throw sdkError
}

const contextCache = new Map()

/**
 * Test seam: when a provider is installed, `getContexts` returns whatever it
 * builds instead of the app.asar SDK contexts. The provider is installed by the
 * black-box fake-broker harness; production never calls it, and clearing it
 * restores the real SDK path (including the cache).
 */
let contextsProvider = null

export function setContextsProvider(provider = null) {
  contextsProvider = typeof provider === 'function' ? provider : null
  contextCache.clear()
}

function cacheKey(creds) {
  return createHash('sha256').update(JSON.stringify(['sdk-v1', creds.appKey, creds.appSecret, creds.accessToken])).digest('hex')
}

/**
 * Read the JWT payload of an OpenAPI access token without verifying it.
 *
 * Longbridge mints paper-trading tokens with `ac: "lb_papertrading"` and a
 * `lb_papertrading_*` issuer key; live tokens use `ac: "lb"`. This is not an
 * authorization check (the broker verifies the signature), only a safety label
 * so the plugin never mistakes a paper token for a live one.
 */
export function tokenAudience(creds) {
  const token = String(creds?.accessToken || '')
  const parts = token.split('.')
  if (parts.length !== 3) return { kind: 'unknown', ac: null, ik: null }
  let payload
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    return { kind: 'unknown', ac: null, ik: null }
  }
  const ac = payload?.ac ? String(payload.ac) : null
  const ik = payload?.ik ? String(payload.ik) : null
  if (/papertrading/i.test(ac || '') || /papertrading/i.test(ik || '')) {
    return { kind: 'paper', ac, ik }
  }
  if (ac === 'lb') return { kind: 'live', ac, ik }
  return { kind: 'unknown', ac, ik }
}

const QUOTE_SOURCE = 'openapi'
const TRADE_STATUS = {
  0: 'Normal',
  1: 'Halted',
  2: 'Delisted',
  3: 'Fuse',
  4: 'PrepareList',
  5: 'CodeMoved',
  6: 'ToBeOpened',
  7: 'SplitStockHalts',
  8: 'Expired',
  9: 'WarrantPrepareList',
  10: 'Suspend',
}

function tradeStatusLabel(value) {
  const code = Number(value)
  if (Number.isFinite(code) && TRADE_STATUS[code]) return TRADE_STATUS[code]
  return typeof value === 'string' && value ? value : null
}

/** Assignment with a defineProperty fallback for native objects without setters. */
function setField(target, key, value) {
  try {
    target[key] = value
    return true
  } catch {
    try {
      Object.defineProperty(target, key, { value, enumerable: true, configurable: true })
      return true
    } catch {
      return false
    }
  }
}

/**
 * The SDK quote has a real `timestamp` but no provenance/status strings. Add
 * them here so every caller sees one quote shape (source, quotedAt, halted).
 */
function decorateQuote(quote) {
  if (!quote || typeof quote !== 'object') return quote
  try {
    const stamp = quote.timestamp instanceof Date ? quote.timestamp.getTime() : Number(quote.timestamp)
    if (Number.isFinite(stamp) && stamp > 0 && !quote.quotedAt) {
      setField(quote, 'quotedAt', new Date(stamp).toISOString())
    }
    setField(quote, 'source', QUOTE_SOURCE)
    const status = tradeStatusLabel(quote.tradeStatus)
    if (status) setField(quote, 'status', status)
    const label = status || (typeof quote.status === 'string' ? quote.status : null)
    setField(quote, 'halted', label === null ? null : label !== 'Normal')
  } catch {
    // A frozen native quote keeps its raw shape; timestamp-based age still works.
  }
  return quote
}

function instrumentQuoteContext(context) {
  try {
    const rawQuote = context.quote
    if (typeof rawQuote !== 'function' || rawQuote.__lbWrapped) return context
    const wrapped = async (...args) => {
      const rows = await rawQuote.apply(context, args)
      return Array.isArray(rows) ? rows.map(decorateQuote) : rows
    }
    wrapped.__lbWrapped = true
    context.quote = wrapped
  } catch {
    // Native object refused the patch; quotes still work, provenance is best-effort.
  }
  return context
}

/**
 * Build (or reuse) the SDK contexts for one credential set.
 * Quote and trade contexts are created lazily: an account with quote-only
 * permission must still be able to read quotes.
 * @param {{appKey: string, appSecret: string, accessToken: string}} creds
 * @param {{httpUrl?: string, language?: string}} [extra]
 */
export function getContexts(creds, extra = {}) {
  if (contextsProvider) return contextsProvider(creds, extra)
  const sdk = loadSdk()
  const key = cacheKey(creds)
  const hit = contextCache.get(key)
  if (hit) return hit

  const options = {}
  if (extra.httpUrl) options.httpUrl = extra.httpUrl
  if (extra.language) options.language = extra.language

  let config = null
  let quoteContext = null
  let tradeContext = null
  const configOf = () => (config ??= sdk.Config.fromApikey(creds.appKey, creds.appSecret, creds.accessToken, options))

  const contexts = {
    key,
    sdk,
    get quote() {
      if (!quoteContext) quoteContext = instrumentQuoteContext(sdk.QuoteContext.new(configOf()))
      return quoteContext
    },
    get trade() {
      tradeContext ??= sdk.TradeContext.new(configOf())
      return tradeContext
    },
  }
  contextCache.set(key, contexts)
  return contexts
}

export function clearContextCache() {
  contextCache.clear()
}

/**
 * Resolve App Key / Secret / Token, most specific source first:
 * encrypted vault > DSH credential record > credentialsFile JSON > environment.
 * A vault that exists but cannot be decrypted does not abort: it is reported via
 * `vaultBroken` / `vaultError` so lb_status can show "保险箱损坏，已降级".
 * Returns { creds, source, vaultBroken?, vaultError?, vaultStatus? } or
 * { creds: null, source: null, missing: [...] }.
 */
export async function resolveCredentials(ctx, config) {
  const missing = []
  const recordKey = 'longbridge-trader/openapi'
  let vaultStatus = null

  // 1. Encrypted vault first: it is the only place a sealed secret lives.
  try {
    const vaulted = openVault()
    if (vaulted) return { creds: vaulted, source: 'vault(DPAPI)', vaultStatus: { present: true, error: null } }
  } catch (error) {
    if (error?.code !== 'VAULT_BROKEN') throw error
    vaultStatus = { present: true, error: String(error?.message ?? error) }
  }
  const withVaultState = (result) =>
    vaultStatus ? { ...result, vaultBroken: true, vaultError: vaultStatus.error, vaultStatus } : result

  const service = readCredentialsService(ctx)
  if (service?.readRecord) {
    try {
      const record = await service.readRecord(recordKey)
      const payload = record?.payload
      if (payload?.appKey && payload?.appSecret && payload?.accessToken) {
        return withVaultState({
          creds: { appKey: payload.appKey, appSecret: payload.appSecret, accessToken: payload.accessToken },
          source: 'credential-store',
        })
      }
    } catch {
      // Store unavailable: fall through to file and env.
    }
  }

  const configured = expandHome(config?.credentialsFile)
  const file = configured || path.join(process.env.USERPROFILE || process.env.HOME || '', '.longbridge', 'openapi.json')
  if (file) {
    if (existsSync(file)) {
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
        if (raw?.appKey && raw?.appSecret && raw?.accessToken) {
          return withVaultState({
            creds: { appKey: String(raw.appKey), appSecret: String(raw.appSecret), accessToken: String(raw.accessToken) },
            source: `file:${file}`,
          })
        }
        missing.push(`文件 ${file} 缺少 appKey/appSecret/accessToken`)
      } catch (error) {
        missing.push(`文件 ${file} 解析失败：${error?.message ?? error}`)
      }
    } else {
      missing.push(`文件不存在：${file}`)
    }
  }

  const env = {
    appKey: process.env.LONGBRIDGE_APP_KEY,
    appSecret: process.env.LONGBRIDGE_APP_SECRET,
    accessToken: process.env.LONGBRIDGE_ACCESS_TOKEN,
  }
  if (env.appKey && env.appSecret && env.accessToken) {
    return withVaultState({ creds: env, source: 'env' })
  }
  missing.push('环境变量 LONGBRIDGE_APP_KEY / LONGBRIDGE_APP_SECRET / LONGBRIDGE_ACCESS_TOKEN 不完整')
  return withVaultState({ creds: null, source: null, missing })
}

/** Read the optional credential service without tripping Cordis's inject guard. */
function readCredentialsService(ctx) {
  try {
    if (typeof ctx?.get === 'function') return ctx.get('credentials')
  } catch {
    // Service not mounted in this profile.
  }
  try {
    return ctx?.credentials
  } catch {
    return undefined
  }
}

export function expandHome(value) {
  if (!value) return ''
  // A truthy non-string (object/number from a hand-edited config) used to throw
  // on `.startsWith` inside resolveCredentials.
  if (typeof value !== 'string') return value
  if (value === '~') return process.env.USERPROFILE || process.env.HOME || ''
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(process.env.USERPROFILE || process.env.HOME || '', value.slice(2))
  }
  return value
}

/** Turn SDK/network failures into one short Chinese sentence the model can act on. */
export function explainError(error) {
  // `String({code:'X'})` is '[object Object]' — exactly the unreadable error we
  // are trying to avoid. Fall back to the code, then to JSON.
  const raw = error?.message ?? error
  const message = redactText(
    typeof raw === 'string'
      ? raw
      : raw && typeof raw === 'object'
        ? String(raw.code || raw.name || JSON.stringify(raw))
        : String(raw ?? 'unknown error'),
  )
  const code = String(error?.code ?? '')
  const openapi = message.match(/code=(\d{6})/)
  const num = openapi ? openapi[1] : ''
  if (num.startsWith('401')) {
    return `凭证无效或已过期（OpenAPI ${num}），请在长桥开发者平台重新生成 Access Token。`
  }
  if (num.startsWith('403')) {
    return `凭证有效但权限不足（OpenAPI ${num}），请确认该应用已开通对应市场的行情与交易权限。`
  }
  if (num === '429001' || num.startsWith('429')) {
    return `行情请求过于频繁（OpenAPI ${num}），稍后再试，或减少一次查询的标的数量。`
  }
  if (num) return `长桥接口返回错误（OpenAPI ${num}）：${message}`
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|timeout/i.test(message)) {
    return `连接长桥服务器失败：${message}。检查网络或代理设置后重试。`
  }
  // Every plugin refusal starts with its code; the model needs one actionable
  // next step, not a dictionary of what the code means.
  const refusal = message.match(/^\[([A-Z][A-Z0-9_]*)\]/)
  const hint = refusal ? ERROR_HINTS[refusal[1]] : null
  if (hint && !message.includes(hint)) return `${message} 建议：${hint}`
  return code ? `${code}：${message}` : message
}

/** One sentence on what to do next, keyed by the refusal code the tools emit. */
const ERROR_HINTS = {
  TOOL_NOT_EXPOSED: '该工具在当前 toolExposure 预设下没有注册；改 cordis.patch.yml 的 toolExposure/toolsets 并重启，或调用已注册的工具。',
  PAPER_ONLY: 'paperOnly 开着时只允许本地模拟；确需实盘就先关掉配置或环境变量并重启。',
  UNKNOWN_FIELD: '去掉不认识的字段名重试，或先不传 fields 取完整输出，再从可用字段里挑。',
  PROTECTION_ACTIVE: '等保护锁到期或处理触发它的持仓；平仓不受锁影响，可以先减仓再开新仓。',
  BROKER_UNCONFIRMED: '先用 lb_orders scope=today 按 remark lbt:<ticketId> 核对券商委托；确认前不要重复下单。',
}

/** Read one OpenAPI credential JSON file directly, bypassing the vault.
 *  Used for the optional second (paper) credential file: the vault holds the
 *  live token, so resolving through the normal chain would return that instead. */
export function readCredentialsFile(file) {
  const target = expandHome(String(file || ''))
  if (!target || !existsSync(target)) return null
  try {
    const raw = JSON.parse(readFileSync(target, 'utf8').replace(/^\uFEFF/, ''))
    if (!raw?.appKey || !raw?.appSecret || !raw?.accessToken) return null
    return {
      creds: { appKey: String(raw.appKey), appSecret: String(raw.appSecret), accessToken: String(raw.accessToken) },
      source: `file:${target}`,
    }
  } catch {
    return null
  }
}
