// Derive local only pilot drafts from current pipeline data. No persistence on read.
import { MARKET_TZ } from '../market.js'
import { marketOfSymbol } from '../pipelines.js'
import { normalizeTeamSpec, validateExistingPipeline } from './spec.js'

const DAY = 24 * 60 * 60 * 1000
const fail = (code, message) => { throw Object.assign(new Error(message), { code, definitive: true }) }

function formatInput(current, now) {
  const capital = Number(current.capital?.amount)
  const { currency, pool, symbols } = current
  if (!Array.isArray(symbols) || !symbols.length) fail('TEAM_DRAFT_SYMBOLS', '请先在管线设置非空标的白名单。')
  const exchangeTimezone = MARKET_TZ[marketOfSymbol(symbols[0])]
  const maxDailyNotional = Math.min(1e10, Number(current.caps?.maxDailyNotional))
  const maxOrderNotional = Math.min(capital, Number(current.caps?.maxOrderNotional), maxDailyNotional)
  const maxOrdersPerDay = Math.min(100, Number(current.caps?.maxDailyOrders))
  const maxima = { maxOrderNotional, maxDailyNotional, maxOrdersPerDay }
  const single = Math.min(currency === 'HKD' ? 10000 : 2000, maxOrderNotional)
  return { capital, currency, pool, symbols, exchangeTimezone, maxima, defaults: {
    pilotUntil: new Date((Math.floor(now / DAY) + 7) * DAY).toISOString(),
    maxOrderNotional: single, maxDailyNotional: Math.min(2 * single, maxDailyNotional),
    maxOrdersPerDay: Math.min(2, maxOrdersPerDay), maxOrdersPerCycle: 1,
  } }
}

export function workspacePilotDraft({ current, others, crew, mode, pendingOrders }, now, form) {
  if (mode !== 'paper' || !current || current.enabled === false || !current.crewRequired || !crew?.enabled || !crew.token) {
    fail('TEAM_NOT_READY', '需要启用的本地模拟管线和团队。')
  }
  const draft = formatInput(current, now)
  const input = form ?? draft.defaults
  if (form && (typeof input.pilotUntil !== 'string' || Date.parse(input.pilotUntil) <= now || Date.parse(input.pilotUntil) > now + 30 * DAY)) {
    fail('TEAM_DRAFT_EXPIRY', '到期时间必须在未来 30 天内，且明确填写时区。')
  }
  const raw = {
    apiVersion: 'team/v2', kind: 'TradingTeam', metadata: { pipeline: current.id, generation: 1 },
    spec: { mode: 'paper', pool: draft.pool, currency: draft.currency, capital: draft.capital, symbols: draft.symbols,
      schedule: { timezone: draft.exchangeTimezone, everyMinutes: 30, pilotUntil: input.pilotUntil },
      risk: { maxOrderNotional: input.maxOrderNotional, maxDailyNotional: input.maxDailyNotional, maxOrdersPerDay: input.maxOrdersPerDay,
        maxOrdersPerCycle: input.maxOrdersPerCycle, maxMarketDataAgeMs: 60000, minThesisChars: 40, minEvidence: 1 },
      runtime: { requireCycle: true, leaseSeconds: 300 },
    },
  }
  const spec = normalizeTeamSpec(raw)
  const overlap = (others || []).filter(p => p.id !== current.id && p.enabled !== false && (p.symbols || []).some(s => spec.symbols.includes(s)))
  if (overlap.length) fail('TEAM_DRAFT_OVERLAP', `白名单与启用管线 ${overlap.map(p => p.id).join('、')} 重叠，请先隔离标的。`)
  validateExistingPipeline(spec, current, others)
  if (pendingOrders) fail('TEAM_DRAFT_PENDING_ORDERS', '管线或白名单标的存在未完成的本地订单，请先处理。')
  return { draft, raw, spec }
}
