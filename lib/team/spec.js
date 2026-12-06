import { createHash } from 'node:crypto'
import { marketOfSymbol, currencyOfSymbol } from '../pipelines.js'
import { MARKET_TZ } from '../market.js'

const fail = message => { throw new Error(`[TEAM_SPEC] ${message}`) }
function number(value, label, { integer = false, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > max || (integer && !Number.isSafeInteger(value))) fail(`${label} 必须是有效正数。`)
  return value
}
function knownFields(obj, allowed) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).some(k => !allowed.includes(k))) fail('存在不支持的配置字段；请使用本地试点模板。')
}
export function normalizeTeamSpec(raw) {
  if (!raw || raw.apiVersion !== 'team/v2' || raw.kind !== 'TradingTeam') fail('apiVersion/kind 不正确。')
  const p = raw.spec, m = raw.metadata
  knownFields(raw, ['apiVersion','kind','metadata','spec'])
  knownFields(m, ['pipeline','generation'])
  knownFields(p, ['mode','pool','currency','capital','symbols','schedule','risk','runtime','strategy'])
  if (!p || !m || !/^PL\d{6,}$/.test(m.pipeline || '')) fail('metadata.pipeline 必须是现有管线编号。')
  if (p.mode !== 'paper') fail('本版本只允许本地 paper 试点。')
  const generation = number(m.generation, 'generation', { integer: true })
  if (!['HKD','USD'].includes(p.currency) || !['short','long'].includes(p.pool)) fail('币种或资金池无效。')
  if (!Array.isArray(p.symbols) || !p.symbols.length || p.symbols.length > 100) fail('symbols 必须是非空白名单。')
  const symbols = [...new Set(p.symbols.map(s => String(s).trim().toUpperCase()))].sort()
  if (symbols.some(s => !/^[A-Z0-9._-]+$/.test(s) || !marketOfSymbol(s) || currencyOfSymbol(s) !== p.currency)) fail('标的市场或币种不匹配。')
  const market = marketOfSymbol(symbols[0]); if (symbols.some(s => marketOfSymbol(s) !== market)) fail('一个试点仅支持一个市场。')
  const schedule = p.schedule || {}, risk = p.risk || {}
  knownFields(schedule, ['timezone','everyMinutes','pilotUntil'])
  knownFields(risk, ['maxOrderNotional','maxDailyNotional','maxOrdersPerDay','maxOrdersPerCycle','maxMarketDataAgeMs','minThesisChars','minEvidence'])
  if (schedule.timezone !== MARKET_TZ[market]) fail('schedule.timezone 与市场不一致。')
  if (typeof schedule.pilotUntil !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/.test(schedule.pilotUntil) || !Number.isFinite(Date.parse(schedule.pilotUntil))) fail('pilotUntil 必须为含时区的时间戳。')
  const capital = number(p.capital, 'capital', { max: 1e10 })
  const maxOrderNotional = number(risk.maxOrderNotional, 'maxOrderNotional', { max: capital })
  const maxDailyNotional = number(risk.maxDailyNotional, 'maxDailyNotional', { max: 1e10 })
  const maxOrdersPerDay = number(risk.maxOrdersPerDay, 'maxOrdersPerDay', { integer: true, max: 100 })
  const maxOrdersPerCycle = number(risk.maxOrdersPerCycle, 'maxOrdersPerCycle', { integer: true, max: maxOrdersPerDay })
  if (maxDailyNotional < maxOrderNotional) fail('日名义额度不能低于单笔额度。')
  // Never echo arbitrary input (especially credentials) into plan output.
  const spec = { pipeline: m.pipeline, generation, mode: 'paper', pool: p.pool, currency: p.currency, capital, symbols, market,
    timezone: schedule.timezone, everyMinutes: number(schedule.everyMinutes, 'everyMinutes', { integer: true, max: 120 }),
    pilotUntil: new Date(Date.parse(schedule.pilotUntil)).toISOString(), maxOrderNotional, maxDailyNotional, maxOrdersPerDay, maxOrdersPerCycle,
    maxMarketDataAgeMs: number(risk.maxMarketDataAgeMs, 'maxMarketDataAgeMs', { integer: true, max: 300000 }),
    minThesisChars: number(risk.minThesisChars, 'minThesisChars', { integer: true, max: 800 }),
    minEvidence: number(risk.minEvidence, 'minEvidence', { integer: true, max: 20 }) }
  if (p.runtime !== undefined) {
    knownFields(p.runtime,['requireCycle','leaseSeconds'])
    if (p.runtime.requireCycle !== true) fail('runtime.requireCycle 必须为 true；不需要时省略 runtime。')
    spec.runtime = Object.freeze({requireCycle:true,leaseSeconds:number(p.runtime.leaseSeconds,'leaseSeconds',{integer:true,max:900})})
  }
  if (p.strategy !== undefined) {
    knownFields(p.strategy, ['version', 'digest'])
    const { version, digest } = p.strategy
    if (typeof version !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(version) ||
        typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
      fail('strategy 需要有效的版本和 SHA-256 摘要。')
    }
    spec.strategy = Object.freeze({ version, digest })
  }
  return Object.freeze({ ...spec, symbols: Object.freeze(symbols), digest: createHash('sha256').update(JSON.stringify(spec)).digest('hex') })
}
export function validateExistingPipeline(spec, pipeline, others = []) {
  if (!pipeline || pipeline.id !== spec.pipeline || pipeline.enabled === false) fail('管线不存在或未启用。')
  if (pipeline.currency !== spec.currency || pipeline.pool !== spec.pool || Number(pipeline.capital?.amount) !== spec.capital) fail('现有管线资金、币种或资金池与 spec 不一致。')
  if (JSON.stringify([...new Set(pipeline.symbols || [])].sort()) !== JSON.stringify(spec.symbols)) fail('现有管线白名单与 spec 不一致。')
  for (const [key, value] of Object.entries({ maxOrderNotional: spec.maxOrderNotional, maxDailyNotional: spec.maxDailyNotional, maxDailyOrders: spec.maxOrdersPerDay })) {
    if (!Number.isFinite(Number(pipeline.caps?.[key])) || value > Number(pipeline.caps[key])) fail(`${key} 超过现有管线上限。`)
  }
  if (others.some(p => p.id !== spec.pipeline && p.enabled !== false && (p.symbols || []).some(s => spec.symbols.includes(s)))) fail('试点标的与其他启用管线重叠，须先隔离。')
  return true
}
