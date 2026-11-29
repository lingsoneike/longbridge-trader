// Pipelines: sub-accounts *inside* a capital pool.
//
// A pool is a quota ("short 45% of equity"). A pipeline narrows that quota to one
// direction — a theme, an asset class, a risk level and, crucially, an explicit
// symbol universe. The direction is enforced by that universe, not by a sector
// classifier: the Longbridge CLI exposes industry symbols and a numeric
// `sector` id, but no symbol→industry mapping, so guessing sectors would be
// fiction. Everything outside the whitelist is refused.
//
// The caps are hard limits: a proposal that would push the pipeline past its
// budget, its daily counters, its per-order ceiling or its open-position count is
// rejected before a ticket exists, and checked again right before execution.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isRestingBuy, restingNotionalOf } from './pools.js'
import { expandHome } from './sdk.js'

// Unique temp names: two concurrent saves in the same process must not share a tmp file.
let tmpCounter = 0

export const PIPELINE_VERSION = 1
export const MAX_PIPELINES = 12
export const MAX_SYMBOLS = 200
export const MAX_NAME = 40
export const MAX_THEME = 40
export const MAX_NOTE = 200
export const MAX_PIPELINE_DECISIONS = 50

export const POOL_IDS = ['short', 'long']
export const KINDS = ['equity', 'bond', 'etf', 'index', 'crypto', 'fund', 'mixed']
export const RISK_LEVELS = ['low', 'medium', 'high']
export const MARKETS = ['HK', 'US', 'SH', 'SZ']

export const KIND_LABEL = {
  equity: '股票',
  bond: '债券',
  etf: 'ETF',
  index: '指数',
  crypto: '加密',
  fund: '基金',
  mixed: '混合',
}

export const RISK_LABEL = { low: '低风险', medium: '中风险', high: '高风险' }

// Sh / Sz trade through the offshore book here: the paper ledger and the risk
// layer both budget A-shares in CNH, so the pipeline must not call it CNY.
const CURRENCY_OF_MARKET = { HK: 'HKD', US: 'USD', SH: 'CNH', SZ: 'CNH' }

export const CURRENCIES = ['HKD', 'USD', 'CNH']
export const MIN_CAPITAL = 100
export const MAX_CAPITAL = 100_000_000

/** CNY is the same bucket as CNH for this plugin; accept it as an alias, store CNH. */
export function normalizeCurrency(raw) {
  const value = String(raw || 'HKD').trim().toUpperCase()
  return value === 'CNY' ? 'CNH' : value
}

export function marketsForCurrency(currency) {
  const value = normalizeCurrency(currency)
  if (value === 'HKD') return ['HK']
  if (value === 'USD') return ['US']
  if (value === 'CNH') return ['SH', 'SZ']
  return []
}

export function capitalText(capital) {
  if (!capital) return '未设定'
  const amount = Number(capital.amount)
  if (!Number.isFinite(amount) || amount <= 0) return '未设定'
  return `${amount.toFixed(2)} ${normalizeCurrency(capital.currency)}`
}

function normalizeCapital(raw, currencyHint) {
  const amount = typeof raw === 'object' && raw !== null ? Number(raw.amount) : Number(raw)
  if (!Number.isFinite(amount) || amount <= 0) return bad('BAD_CAPITAL', '资金必须是大于 0 的数字。')
  if (amount < MIN_CAPITAL) return bad('BAD_CAPITAL', `资金至少 ${MIN_CAPITAL}。`)
  if (amount > MAX_CAPITAL) return bad('BAD_CAPITAL', `单条管线资金上限 ${MAX_CAPITAL}。`)
  const currency = normalizeCurrency(
    typeof raw === 'object' && raw !== null && raw.currency ? raw.currency : currencyHint,
  )
  if (!CURRENCIES.includes(currency)) return bad('BAD_CURRENCY', `币种只能是 ${CURRENCIES.join(' / ')}。`)
  return { ok: true, capital: { amount, currency } }
}

/** Caps are derived from the money, so the user only types capital + direction. */
export function deriveCaps(amount, overrides = {}) {
  const base = {
    maxNotional: Math.round(amount),
    maxOrderNotional: Math.max(1, Math.round(amount * 0.25)),
    maxDailyOrders: 4,
    maxDailyNotional: Math.round(amount * 0.5),
    maxPositions: 5,
  }
  return normalizeCaps(overrides, base)
}

/** Conservative defaults: a new pipeline is small until someone raises it. */
export const DEFAULT_CAPS = {
  maxNotional: 60000,
  maxOrderNotional: 20000,
  maxDailyOrders: 3,
  maxDailyNotional: 40000,
  maxPositions: 5,
}

const CAP_FIELDS = ['maxNotional', 'maxOrderNotional', 'maxDailyOrders', 'maxDailyNotional', 'maxPositions']

export function defaultPipelines() {
  return { version: PIPELINE_VERSION, seq: 0, items: [], decisions: [] }
}

export function localDay(now = Date.now()) {
  const d = new Date(now)
  const pad = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function bad(code, message) {
  return { ok: false, code, message }
}

export function loadPipelines(file) {
  const target = expandHome(file)
  const notes = []
  let recovered = null
  let raw = null
  try {
    if (target && existsSync(target)) raw = JSON.parse(readFileSync(target, 'utf8'))
  } catch {
    try {
      recovered = `${target}.corrupt-${Date.now()}`
      renameSync(target, recovered)
    } catch {
      recovered = null
    }
    notes.push('pipelines.json 读不出来，已改名备份，管线回到空配置（下单会因为没有管线而被拒）。')
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items)) return { state: defaultPipelines(), notes, recovered }
  const state = defaultPipelines()
  state.seq = Math.max(0, Math.round(Number(raw.seq) || 0))
  state.items = raw.items
    .filter((item) => item && typeof item.id === 'string')
    .map((item) => {
      // `pipelineById` looks ids up uppercased; a lowercase id on disk loaded fine
      // but could never be found again.
      item.id = item.id.trim().toUpperCase()
      // A hand-edited or partially-written record must not silently lose caps:
      // `undefined > n` is false, which used to disable every check. Merge the
      // missing keys with defaults, then validate the shape; an invalid record
      // stays visible but disabled instead of becoming half-enforced.
      const normalized = normalizeCaps(item.caps, DEFAULT_CAPS)
      const caps = normalized.ok ? normalized.caps : DEFAULT_CAPS
      const next = { ...item, caps }
      const shape = validateShape(next)
      if (!normalized.ok || !shape.ok) {
        next.enabled = false
        next.disabledReason = normalized.ok ? shape.message : normalized.message
        notes.push(`管线 ${item.id} 配置不完整，已停用：${next.disabledReason}`)
      }
      return next
    })
  state.seq = Math.max(state.seq, ...state.items.map((item) => Number(String(item.id).replace(/\D/g, '')) || 0))
  if (Array.isArray(raw.decisions)) state.decisions = raw.decisions.slice(-MAX_PIPELINE_DECISIONS)
  return { state, notes, recovered }
}

export function savePipelines(file, state) {
  const target = expandHome(file)
  if (!target) return false
  try {
    mkdirSync(path.dirname(target), { recursive: true })
    const tmp = `${target}.tmp-${process.pid}-${++tmpCounter}-${Date.now().toString(36)}`
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    renameSync(tmp, target)
    return true
  } catch {
    return false
  }
}

export function pipelinesOf(state, poolId = null, { enabledOnly = false } = {}) {
  return (state?.items || []).filter(
    (item) => (!poolId || item.pool === poolId) && (!enabledOnly || item.enabled !== false),
  )
}

export function pipelineById(state, id) {
  const wanted = String(id || '').trim().toUpperCase()
  if (!wanted) return null
  return (state?.items || []).find((item) => item.id === wanted) || null
}

export function currencyOfSymbol(symbol) {
  const market = String(symbol || '').split('.').pop()?.toUpperCase() || ''
  return CURRENCY_OF_MARKET[market] || null
}

export function marketOfSymbol(symbol) {
  return String(symbol || '').split('.').pop()?.toUpperCase() || ''
}

function normalizeSymbols(list) {
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const symbol = String(raw || '').trim().toUpperCase()
    if (!symbol) continue
    if (!out.includes(symbol)) out.push(symbol)
  }
  return out
}

/**
 * The one invariant every pipeline must satisfy, whether it was just created or
 * patched: currency ↔ markets ↔ symbols prefixes must agree. A record that breaks
 * it can exist but can never trade, so it must not reach the state file.
 * @returns {{ok:true} | {ok:false, code:string, message:string}}
 */
export function validateShape(pipeline = {}) {
  const currency = normalizeCurrency(pipeline.currency)
  if (!CURRENCIES.includes(currency)) return bad('BAD_CURRENCY', `currency 只能是 ${CURRENCIES.join(' / ')}。`)

  const markets = Array.isArray(pipeline.markets) ? pipeline.markets : []
  if (!markets.length) return bad('BAD_MARKETS', 'markets 至少要有一个市场。')
  for (const market of markets) {
    if (!MARKETS.includes(market)) return bad('BAD_MARKET', `market 只能是 ${MARKETS.join(' / ')}。`)
    if (CURRENCY_OF_MARKET[market] !== currency) {
      return bad('CURRENCY_MISMATCH', `${market} 市场的结算币种是 ${CURRENCY_OF_MARKET[market]}，与管线币种 ${currency} 不一致。`)
    }
  }

  const symbols = Array.isArray(pipeline.symbols) ? pipeline.symbols : []
  for (const symbol of symbols) {
    const market = marketOfSymbol(symbol)
    if (!MARKETS.includes(market)) return bad('BAD_SYMBOL', `${symbol} 的市场后缀不认识（支持 ${MARKETS.join(' / ')}）。`)
    if (!markets.includes(market)) {
      return bad('SYMBOL_OUTSIDE_MARKETS', `${symbol} 属于 ${market} 市场，但管线只开了 ${markets.join(' / ')}。`)
    }
  }
  return { ok: true }
}

function normalizeCaps(raw, base = DEFAULT_CAPS) {
  const caps = { ...base }
  for (const key of CAP_FIELDS) {
    if (raw?.[key] === undefined || raw?.[key] === null) continue
    const value = Number(raw[key])
    if (!Number.isFinite(value) || value <= 0) return { ok: false, code: 'BAD_CAP', message: `caps.${key} 必须是正数。` }
    const rounded = key === 'maxPositions' || key === 'maxDailyOrders' ? Math.round(value) : value
    if (key === 'maxDailyOrders' && rounded > 100) {
      return { ok: false, code: 'BAD_CAP', message: 'caps.maxDailyOrders 最多 100 笔/天，避免把日限设成没有上限。' }
    }
    if (key === 'maxPositions' && rounded > 100) {
      return { ok: false, code: 'BAD_CAP', message: 'caps.maxPositions 最多 100 个，避免把持仓数设成没有上限。' }
    }
    caps[key] = rounded
  }
  return { ok: true, caps }
}

function validateCaps(caps, { capital = null } = {}) {
  if (capital && caps.maxNotional > Number(capital.amount) + 1e-9) {
    return bad('BAD_CAP', `总额度 ${caps.maxNotional} 不能超过管线资金 ${capitalText(capital)}。`)
  }
  if (!(caps.maxOrderNotional <= caps.maxNotional)) {
    return bad('BAD_CAP', `单笔上限 ${caps.maxOrderNotional} 不能大于管线总额度 ${caps.maxNotional}。`)
  }
  if (!(caps.maxDailyNotional <= caps.maxNotional * caps.maxDailyOrders)) {
    return bad(
      'BAD_CAP',
      `当日名义上限 ${caps.maxDailyNotional} 超过了总额度 × 每日笔数（${caps.maxNotional} × ${caps.maxDailyOrders}）。`,
    )
  }
  if (caps.maxPositions < 1) return bad('BAD_CAP', 'maxPositions 至少为 1。')
  return { ok: true }
}

export function describeDirection(direction = {}) {
  const parts = []
  if (direction.theme) parts.push(String(direction.theme))
  if (direction.kind) parts.push(KIND_LABEL[direction.kind] || direction.kind)
  if (direction.riskLevel) parts.push(RISK_LABEL[direction.riskLevel] || direction.riskLevel)
  return parts.join(' · ') || '未设置方向'
}

export function capsText(caps = {}) {
  return [
    `总额 ${caps.maxNotional}`,
    `单笔 ${caps.maxOrderNotional}`,
    `每日 ${caps.maxDailyOrders} 笔/${caps.maxDailyNotional}`,
    `持仓 ${caps.maxPositions}`,
  ].join('，')
}

/**
 * @param {object} state pipelines state
 * @param {object} input { name, pool, theme, kind, riskLevel, currency, markets, symbols, caps, note }
 */
export function createPipeline(state, input = {}, { now = Date.now() } = {}) {
  if (pipelinesOf(state).length >= MAX_PIPELINES) return bad('TOO_MANY_PIPELINES', `最多 ${MAX_PIPELINES} 条管线。`)
  const pool = String(input.pool || '').trim().toLowerCase()
  if (!POOL_IDS.includes(pool)) return bad('BAD_POOL', 'pool 只能是 short 或 long。')

  // Two ways in. The human path types money + a direction and nothing else; the
  // crew path later fills the universe and tightens the caps. The structured path
  // (everything spelled out) stays for scripts and tests.
  const hasCapital = !(input.capital === undefined || input.capital === null || input.capital === '')
  const parsedCapital = hasCapital ? normalizeCapital(input.capital, input.currency) : null
  if (parsedCapital && !parsedCapital.ok) return parsedCapital
  const capital = parsedCapital ? parsedCapital.capital : null
  if (!capital && !(input.caps && typeof input.caps === 'object' && Object.keys(input.caps).length)) {
    return bad(
      'CAPITAL_REQUIRED',
      '新建管线要指定资金（capital）：管线 = 一笔钱 + 一个方向，额度从这笔钱推导；没有钱就没有额度。脚本/测试走结构化路径时请显式给 caps。',
    )
  }
  const themeInput = String(input.theme || (input.direction && input.direction.theme) || '').trim()
  const name = String(input.name || (capital ? themeInput : '')).trim()
  if (!name) return bad('NAME_REQUIRED', capital ? '给这条管线一个名字，或者至少写一句方向（会拿来当名字）。' : '管线要有名字。')
  if (name.length > MAX_NAME) return bad('NAME_TOO_LONG', `名字最多 ${MAX_NAME} 字。`)
  if (pipelinesOf(state).some((item) => item.name === name)) return bad('NAME_TAKEN', `已经有叫「${name}」的管线。`)

  const kind = String(input.kind || (capital ? 'mixed' : 'equity')).trim().toLowerCase()
  if (!KINDS.includes(kind)) return bad('BAD_KIND', `kind 只能是 ${KINDS.join(' / ')}。`)
  const riskLevel = String(input.riskLevel || 'medium').trim().toLowerCase()
  if (!RISK_LEVELS.includes(riskLevel)) return bad('BAD_RISK', `riskLevel 只能是 ${RISK_LEVELS.join(' / ')}。`)
  const theme = themeInput
  if (theme.length > MAX_THEME) return bad('THEME_TOO_LONG', `方向说明最多 ${MAX_THEME} 字。`)

  const requestedMarkets = Array.isArray(input.markets) && input.markets.length ? input.markets : null
  const markets = []
  if (capital) {
    const allowed = marketsForCurrency(capital.currency)
    for (const market of requestedMarkets || allowed) {
      const value = String(market || '').trim().toUpperCase()
      if (!MARKETS.includes(value)) return bad('BAD_MARKET', `market 只能是 ${MARKETS.join(' / ')}。`)
      if (!allowed.includes(value)) {
        return bad('CURRENCY_MISMATCH', `${capital.currency} 资金只能做 ${allowed.join(' / ')}，不能做 ${value}。`)
      }
      if (!markets.includes(value)) markets.push(value)
    }
  } else {
    for (const raw of requestedMarkets || ['HK']) {
      const market = String(raw || '').trim().toUpperCase()
      if (!MARKETS.includes(market)) return bad('BAD_MARKET', `market 只能是 ${MARKETS.join(' / ')}。`)
      if (!markets.includes(market)) markets.push(market)
    }
  }
  const currency = normalizeCurrency(capital ? capital.currency : input.currency || CURRENCY_OF_MARKET[markets[0]])

  const symbols = normalizeSymbols(input.symbols)
  if (symbols.length > MAX_SYMBOLS) return bad('TOO_MANY_SYMBOLS', `标的白名单最多 ${MAX_SYMBOLS} 个。`)
  // Same check create and update run, so the two paths cannot drift apart.
  const shape = validateShape({ currency, markets, symbols })
  if (!shape.ok) return shape

  const note = String(input.note || '').trim()
  if (note.length > MAX_NOTE) return bad('NOTE_TOO_LONG', `备注最多 ${MAX_NOTE} 字。`)
  const normalized = capital ? deriveCaps(capital.amount, input.caps) : normalizeCaps(input.caps)
  if (!normalized.ok) return normalized
  const capsOk = validateCaps(normalized.caps, { capital })
  if (!capsOk.ok) return capsOk

  state.seq += 1
  const pipeline = {
    id: `PL${String(state.seq).padStart(6, '0')}`,
    name,
    pool,
    direction: { theme, kind, riskLevel },
    currency,
    markets,
    symbols,
    capital,
    caps: normalized.caps,
    enabled: true,
    note,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  }
  state.items.push(pipeline)
  record(state, { action: 'create', pipelineId: pipeline.id, after: pipeline, now })
  return { ok: true, pipeline }
}

export function updatePipeline(state, id, patch = {}, { now = Date.now(), allowCapital = false } = {}) {
  const pipeline = pipelineById(state, id)
  if (!pipeline) return bad('PIPELINE_UNKNOWN', `没有管线 ${id}。`)
  const before = JSON.parse(JSON.stringify(pipeline))
  const next = { ...pipeline }
  const currencyLocked = Boolean(pipeline.capital)
  let clampedCaps = null

  if (patch.capital !== undefined) {
    if (!allowCapital) return bad('CONFIRM_REQUIRED', '改管线资金要由人确认（confirm="CAPITAL"）。')
    const parsed = normalizeCapital(patch.capital, pipeline.currency)
    if (!parsed.ok) return parsed
    if (parsed.capital.currency !== pipeline.currency) {
      return bad('BAD_CURRENCY', `这条管线的资金是 ${pipeline.currency}，不能换成 ${parsed.capital.currency}；请新建一条管线。`)
    }
    next.capital = parsed.capital
  }

  if (patch.name !== undefined) {
    const name = String(patch.name).trim()
    if (!name) return bad('NAME_REQUIRED', '管线要有名字。')
    if (name.length > MAX_NAME) return bad('NAME_TOO_LONG', `名字最多 ${MAX_NAME} 字。`)
    if (pipelinesOf(state).some((item) => item !== pipeline && item.name === name)) {
      return bad('NAME_TAKEN', `已经有叫「${name}」的管线。`)
    }
    next.name = name
  }
  if (patch.pool !== undefined) {
    const pool = String(patch.pool).trim().toLowerCase()
    if (!POOL_IDS.includes(pool)) return bad('BAD_POOL', 'pool 只能是 short 或 long。')
    // Positions and fills remember the pool they were booked under; silently
    // switching pools would make the paper ledger disagree with the budget.
    if (pool !== next.pool) {
      return bad('POOL_LOCKED', `管线 ${pipeline.id} 属于${next.pool === 'short' ? '短线池' : '长线池'}，不能改挂到别的池；要换池请新建管线并把旧仓清掉。`)
    }
  }
  const direction = { ...next.direction }
  if (patch.theme !== undefined) {
    const theme = String(patch.theme).trim()
    if (theme.length > MAX_THEME) return bad('THEME_TOO_LONG', `方向说明最多 ${MAX_THEME} 字。`)
    direction.theme = theme
  }
  if (patch.kind !== undefined) {
    const kind = String(patch.kind).trim().toLowerCase()
    if (!KINDS.includes(kind)) return bad('BAD_KIND', `kind 只能是 ${KINDS.join(' / ')}。`)
    direction.kind = kind
  }
  if (patch.riskLevel !== undefined) {
    const riskLevel = String(patch.riskLevel).trim().toLowerCase()
    if (!RISK_LEVELS.includes(riskLevel)) return bad('BAD_RISK', `riskLevel 只能是 ${RISK_LEVELS.join(' / ')}。`)
    direction.riskLevel = riskLevel
  }
  next.direction = direction
  if (currencyLocked && (patch.currency !== undefined || patch.markets !== undefined)) {
    return bad('CURRENCY_LOCKED', '这条管线的资金已经定了币种和市场，改市场要新建管线；只能改标的白名单和上限。')
  }
  // Structure-only pipelines (no capital) have no currency lock, but the patch
  // used to be dropped on the floor here: accept it, and validate it.
  if (patch.currency !== undefined) {
    const currency = String(patch.currency).trim().toUpperCase()
    if (!CURRENCIES.includes(currency)) return bad('BAD_CURRENCY', `currency 只能是 ${CURRENCIES.join(' / ')}。`)
    next.currency = currency
  }
  if (patch.markets !== undefined) {
    const markets = Array.isArray(patch.markets) ? patch.markets : [patch.markets]
    const cleaned = [...new Set(markets.map((item) => String(item || '').trim().toUpperCase()).filter(Boolean))]
    if (!cleaned.length) return bad('BAD_MARKETS', 'markets 至少要有一个市场。')
    const unknown = cleaned.filter((item) => !MARKETS.includes(item))
    if (unknown.length) return bad('BAD_MARKETS', `不认识的市场：${unknown.join('/')}（只能是 ${MARKETS.join('/')}）。`)
    next.markets = cleaned
  }
  if (patch.note !== undefined) {
    const note = String(patch.note).trim()
    if (note.length > MAX_NOTE) return bad('NOTE_TOO_LONG', `备注最多 ${MAX_NOTE} 字。`)
    next.note = note
  }
  if (patch.symbols !== undefined) {
    const symbols = normalizeSymbols(patch.symbols)
    if (symbols.length > MAX_SYMBOLS) return bad('TOO_MANY_SYMBOLS', `标的白名单最多 ${MAX_SYMBOLS} 个。`)
    next.symbols = symbols
  }
  if (patch.caps !== undefined) {
    const normalized = normalizeCaps(patch.caps, next.caps)
    if (!normalized.ok) return normalized
    const capsOk = validateCaps(normalized.caps, { capital: next.capital || null })
    if (!capsOk.ok) return capsOk
    next.caps = normalized.caps
  } else if (next.capital && next.caps.maxNotional > Number(next.capital.amount) + 1e-9) {
    // Shrinking the money must not leave caps that the money can never cover:
    // clamp them down (a tightening is safe) instead of rejecting the edit.
    const amount = Number(next.capital.amount)
    const caps = next.caps
    const tightened = {
      ...caps,
      maxNotional: amount,
      maxDailyNotional: Math.min(Number(caps.maxDailyNotional), amount),
      maxOrderNotional: Math.min(Number(caps.maxOrderNotional), amount),
    }
    clampedCaps = Object.keys(tightened).filter((key) => tightened[key] !== caps[key])
    next.caps = tightened
  }
  // Re-run the create-time invariant on the merged record: a structured patch must
  // not be able to build e.g. USD + ["HK"] + ["700.HK"], a pipeline that can exist
  // but can never trade. Reject the edit instead of persisting the inconsistency.
  const shape = validateShape(next)
  if (!shape.ok) return shape

  next.updatedAt = new Date(now).toISOString()
  Object.assign(pipeline, next)
  record(state, { action: 'update', pipelineId: pipeline.id, before, after: JSON.parse(JSON.stringify(pipeline)), now })
  return clampedCaps ? { ok: true, pipeline, clampedCaps } : { ok: true, pipeline }
}

export function setPipelineEnabled(state, id, enabled, { now = Date.now() } = {}) {
  const pipeline = pipelineById(state, id)
  if (!pipeline) return bad('PIPELINE_UNKNOWN', `没有管线 ${id}。`)
  const next = Boolean(enabled)
  if (pipeline.enabled === next) return { ok: true, pipeline, changed: false }
  pipeline.enabled = next
  pipeline.updatedAt = new Date(now).toISOString()
  record(state, { action: next ? 'enable' : 'disable', pipelineId: pipeline.id, now })
  return { ok: true, pipeline, changed: true }
}

export function removePipeline(state, id, { confirm, now = Date.now() } = {}) {
  const pipeline = pipelineById(state, id)
  if (!pipeline) return bad('PIPELINE_UNKNOWN', `没有管线 ${id}。`)
  if (String(confirm || '') !== 'DELETE') return bad('CONFIRM_REQUIRED', '删除管线要 confirm="DELETE"。')
  state.items = state.items.filter((item) => item !== pipeline)
  record(state, { action: 'remove', pipelineId: pipeline.id, before: pipeline, now })
  return { ok: true, pipeline }
}

function record(state, entry) {
  state.decisions = [...(state.decisions || []), { at: new Date(entry.now).toISOString(), ...entry }].slice(-MAX_PIPELINE_DECISIONS)
}

export function recentDecisions(state, { pipelineId = null, limit = 10 } = {}) {
  const items = (state?.decisions || []).filter((item) => !pipelineId || item.pipelineId === pipelineId)
  return items.slice(-limit).reverse()
}

// ---- human-readable change log ---------------------------------------------

const CHANGE_FIELDS = [
  ['name', '名字'],
  ['kind', '资产类别'],
  ['riskLevel', '风险等级'],
  ['capital', '资金'],
  ['symbols', '白名单'],
  ['caps', '上限'],
  ['enabled', '状态'],
  ['note', '备注'],
]

function changeValue(field, value) {
  if (field === 'symbols') {
    const list = Array.isArray(value) ? value : []
    if (!list.length) return '（空）'
    return list.length <= 6 ? list.join('、') : `${list.slice(0, 6).join('、')} 等 ${list.length} 个`
  }
  if (field === 'caps') return value ? capsText(value) : '（无）'
  if (field === 'capital') return value ? `${value.amount} ${value.currency}` : '（无）'
  if (field === 'enabled') return value === false ? '停用' : '启用'
  if (field === 'kind') return KIND_LABEL[value] || String(value)
  if (field === 'riskLevel') return RISK_LABEL[value] || String(value)
  return value === null || value === undefined || value === '' ? '（空）' : String(value)
}

/**
 * What a pipeline update actually changed, in words. The panel shows this as the
 * team's "strategy iteration" log: direction, whitelist, caps, money, note.
 */
export function describeChange(before, after) {
  if (!before || !after) return []
  const out = []
  // Direction lives in `direction`, not in a flat `theme` field, so a pure
  // direction edit used to produce an empty change list ("改了什么" 永远看不到).
  const dirOf = (item) =>
    item.direction && typeof item.direction === 'object'
      ? item.direction
      : { theme: item.theme, kind: item.kind, riskLevel: item.riskLevel }
  const dirBefore = dirOf(before)
  const dirAfter = dirOf(after)
  if (JSON.stringify(dirBefore) !== JSON.stringify(dirAfter)) {
    out.push({
      field: 'direction',
      label: '方向',
      from: describeDirection(dirBefore),
      to: describeDirection(dirAfter),
    })
  }
  for (const [field, label] of CHANGE_FIELDS) {
    const a = before[field] ?? null
    const b = after[field] ?? null
    if (JSON.stringify(a) === JSON.stringify(b)) continue
    out.push({ field, label, from: changeValue(field, a), to: changeValue(field, b) })
  }
  return out
}

// ---- usage and hard checks -------------------------------------------------

/**
 * @param {object} paperState paper ledger state
 * @param {object} pipeline pipeline record
 * @param {object} [priceMap] quotes by symbol, used only to estimate a resting
 *   order that has neither a planned notional nor a limit price
 */
export function pipelineExposure(paperState, pipeline, priceMap = {}) {
  const id = pipeline.id
  let marketValue = 0
  let quantity = 0
  const symbols = []
  for (const position of Object.values(paperState?.positions || {})) {
    // Shadow fills are calibration only and never consume a pool/pipeline budget.
    if ((position.book || 'paper') === 'shadow') continue
    if (position.quantity <= 0 || position.pipeline !== id) continue
    const last = Number(position.lastPrice) || Number(position.avgCost) || 0
    marketValue += last * position.quantity
    quantity += position.quantity
    symbols.push({ symbol: position.symbol, quantity: position.quantity })
  }
  // A short is a position too: its liability consumes the pipeline's total
  // budget and its symbol occupies one of the maxPositions slots. Ignoring it
  // let a pipeline open unlimited shorts on top of its long book.
  for (const short of Object.values(paperState?.shorts || {})) {
    if ((short.book || 'paper') === 'shadow') continue
    if (Number(short.quantity) <= 0 || short.pipeline !== id) continue
    const last = Number(short.lastPrice) || Number(short.avgPrice) || 0
    marketValue += last * Number(short.quantity)
    quantity += Number(short.quantity)
    symbols.push({ symbol: short.symbol, quantity: -Number(short.quantity) })
  }
  let restingNotional = 0
  let restingCount = 0
  for (const order of paperState?.orders || []) {
    if (order.status !== 'New' || order.pipeline !== id) continue
    if ((order.book || 'paper') === 'shadow') continue
    // Same rule as the pool budget: an unfilled sell waits to release a position,
    // it does not reserve money and must not block the next buy.
    if (!isRestingBuy(order)) continue
    // Older resting orders have no notional; limit price — or last price for a
    // market order — is the best estimate, far safer than counting them as zero.
    const last = Number(priceMap[order.symbol]?.lastDone)
    restingNotional += restingNotionalOf(order, Number.isFinite(last) && last > 0 ? last : null)
    restingCount += 1
  }
  return { marketValue, quantity, positions: symbols, restingNotional, restingCount }
}

/**
 * Reject a proposal/execution that would break the pipeline's limits.
 * @param {object} args
 * @param {object} args.pipeline the pipeline record
 * @param {object} args.order {symbol, side, quantity, orderType, price}
 * @param {object|null} args.quote latest quote ({lastDone})
 * @param {object} args.paperState paper ledger state
 * @param {Array} args.pendingTickets approved but not executed tickets for this pipeline
 * @param {{count:number, notional:number}} args.daily today's usage for this pipeline
 * @param {'paper'|'live'} [args.mode] which book the exposure numbers come from.
 *   In `live` the broker holds the shares and the plugin cannot attribute them to a
 *   pipeline, so book-dependent caps (total size, position count, cross-pipeline
 *   conflicts) are NOT enforced — the result says `enforced:false` instead of
 *   pretending. Order size, daily count/notional and the whitelist still bind.
 */
export function checkPipeline({
  pipeline,
  order,
  quote = null,
  paperState = {},
  pendingTickets = [],
  daily = { count: 0, notional: 0 },
  mode = 'paper',
  reduceRisk = false,
  unlimited = false,
}) {
  const paperMode = mode !== 'live'
  const symbol = String(order?.symbol || '').trim().toUpperCase()
  const market = marketOfSymbol(symbol)
  if (!marketsOf(pipeline).includes(market)) {
    return bad('DIRECTION_BLOCKED', `管线「${pipeline.name}」只做 ${marketsOf(pipeline).join(' / ')}，${symbol} 不在其市场范围内。`)
  }
  if (!pipeline.symbols || !pipeline.symbols.length) {
    // An empty whitelist is not "anything goes by accident": say it out loud.
    return bad(
      'DIRECTION_UNSET',
      `管线「${pipeline.name}」还没有标的白名单，拒绝下单；先用 lb_pipeline action=update 设置 symbols（方向靠白名单硬约束）。`,
    )
  }
  if (!pipeline.symbols.includes(symbol)) {
    return bad('DIRECTION_BLOCKED', `${symbol} 不在管线「${pipeline.name}」的标的范围内（方向：${describeDirection(pipeline.direction)}）。`)
  }
  const currency = currencyOfSymbol(symbol)
  if (currency !== pipeline.currency) {
    return bad('CURRENCY_MISMATCH', `${symbol} 是 ${currency} 计价，管线「${pipeline.name}」只做 ${pipeline.currency}。`)
  }

  const side = String(order?.side || '').trim()
  const isBuy = side !== 'Sell'
  const quantity = Number(order?.quantity) || 0
  const last = Number(quote?.lastDone)
  const limit = Number(order?.price)
  // Conservative reference price: a limit far below the market must not shrink the
  // notional that the cap is checked against (that was a real bypass in the risk layer).
  const reference = isBuy
    ? Math.max(Number.isFinite(limit) && limit > 0 ? limit : 0, Number.isFinite(last) && last > 0 ? last : 0)
    : Number.isFinite(limit) && limit > 0
      ? limit
      : Number.isFinite(last) && last > 0
        ? last
        : 0
  const notional = reference * quantity
  if (!(notional > 0)) return bad('NO_REFERENCE_PRICE', '算不出这笔的名义金额（没有价格），拒绝。')

  const caps = pipeline.caps || DEFAULT_CAPS
  // A closing sell reduces exposure; applying the per-order cap to it can trap a
  // position that grew past the cap (or a stop-loss larger than the cap). Opening
  // a short is still a new risk and is capped.
  if (!unlimited && !reduceRisk && notional > caps.maxOrderNotional) {
    return bad(
      'PIPELINE_ORDER_CAP',
      `单笔 ${notional.toFixed(2)} ${currency} 超过管线「${pipeline.name}」单笔上限 ${caps.maxOrderNotional}。`,
    )
  }

  const pending = pendingTickets.reduce(
    (acc, ticket) => {
      const tNotional = Number(ticket.fields?.notional) || 0
      // A pending sell releases money; counting it as future exposure blocked buys
      // that the cash from that sell would have paid for.
      const isSell = String(ticket.fields?.side || '').toLowerCase() === 'sell'
      return { notional: acc.notional + (isSell ? 0 : tNotional), count: acc.count + 1 }
    },
    { notional: 0, count: 0 },
  )
  const exposure = pipelineExposure(paperState, pipeline)
  // Daily counters are about how busy the book is, not about direction: a sell
  // burns the same broker/attention budget as a buy, so both are counted.
  const dailyCount = Number(daily.count) || 0
  const dailyNotional = Number(daily.notional) || 0
  // Exit orders must not be blocked by the daily budget: the same logic that keeps
  // a stop-loss working in risk.js applies to the pipeline's own counters.
  if (!unlimited && !reduceRisk && dailyCount + 1 > caps.maxDailyOrders) {
    return bad('PIPELINE_DAILY', `管线「${pipeline.name}」今天已经下了 ${dailyCount} 笔，上限 ${caps.maxDailyOrders} 笔。`)
  }
  if (!unlimited && !reduceRisk && dailyNotional + notional > caps.maxDailyNotional) {
    return bad(
      'PIPELINE_DAILY',
      `管线「${pipeline.name}」今日名义金额 ${dailyNotional.toFixed(2)} + 本单 ${notional.toFixed(2)} 超过上限 ${caps.maxDailyNotional}。`,
    )
  }
  // Anything that is not explicitly `reduceRisk` opens exposure — including a
  // sell that opens a short, which used to skip the budget check entirely.
  if (!unlimited && !reduceRisk && paperMode) {
    const total = exposure.marketValue + exposure.restingNotional + pending.notional + notional
    if (total > caps.maxNotional) {
      return bad(
        'PIPELINE_BUDGET',
        `管线「${pipeline.name}」总额度 ${caps.maxNotional} ${currency} 不够：持仓 ${exposure.marketValue.toFixed(2)} + 挂单 ${exposure.restingNotional.toFixed(2)} + 在途票据 ${pending.notional.toFixed(2)} + 本单 ${notional.toFixed(2)} = ${total.toFixed(2)}。`,
      )
    }
    // A short is a position too: without it a new short never counted towards
    // maxPositions.
    const holds = new Set(exposure.positions.map((row) => row.symbol))
    for (const row of Object.values(paperState?.shorts || {})) {
      if (row?.symbol && Number(row.quantity) > 0) holds.add(row.symbol)
    }
    const pendingSymbols = new Set(pendingTickets.map((ticket) => ticket.fields?.symbol))
    const addsNewPosition = !holds.has(symbol) && !pendingSymbols.has(symbol)
    const symbolCount = new Set([...holds, ...pendingSymbols]).size
    if (addsNewPosition && symbolCount >= caps.maxPositions) {
      return bad(
        'PIPELINE_MAX_POSITIONS',
        `管线「${pipeline.name}」最多同时持有 ${caps.maxPositions} 个新仓，现在已有 ${symbolCount} 个。`,
      )
    }
  }

  // One symbol, one pipeline: the paper ledger keys positions by symbol, so two
  // pipelines claiming the same name would double-count the same shares. Only
  // meaningful when the plugin owns the book.
  if (paperMode) {
    const held = paperState?.positions?.[symbol]
    if (held && held.quantity > 0 && held.pipeline && held.pipeline !== pipeline.id) {
      return bad(
        'PIPELINE_CONFLICT',
        `${symbol} 已经挂在管线 ${held.pipeline} 上，同一标的不能在两条管线里重复占用（先清仓或合并管线）。`,
      )
    }
    const short = paperState?.shorts?.[symbol]
    if (short && Number(short.quantity) > 0 && short.pipeline && short.pipeline !== pipeline.id) {
      return bad(
        'PIPELINE_CONFLICT',
        `${symbol} 的空头挂在管线 ${short.pipeline} 上，同一标的不能跨管线重复占用。`,
      )
    }
    const resting = (paperState?.orders || []).find(
      (row) => row.status === 'New' && row.symbol === symbol && row.pipeline && row.pipeline !== pipeline.id,
    )
    if (resting) {
      return bad(
        'PIPELINE_CONFLICT',
        `${symbol} 在管线 ${resting.pipeline} 还有一张未成交挂单（${resting.id}），同一标的不能跨管线挂单。`,
      )
    }
  }
  return { ok: true, notional, reference, currency, enforced: paperMode, mode }
}

function marketsOf(pipeline) {
  return Array.isArray(pipeline.markets) && pipeline.markets.length ? pipeline.markets : ['HK']
}

/** Sum of the caps of every enabled pipeline in a pool, for the "is this over budget" hint. */
export function capsByPool(state) {
  const out = {}
  for (const pipeline of pipelinesOf(state, null, { enabledOnly: true })) {
    const currency = pipeline.currency
    out[pipeline.pool] = out[pipeline.pool] || {}
    out[pipeline.pool][currency] = (out[pipeline.pool][currency] || 0) + (pipeline.caps?.maxNotional || 0)
  }
  return out
}
