// Read-only, retrospective. Do not feed this population back into forecastStats:
// that separate 90-day calculation is used by the proposal confidence gate.
import { MAX_HORIZON_DAYS, ROLE_IDS, settleForecast } from './outlook.js'

const DAY = 86_400_000
const feeds = new Set(['长桥 CLI', '长桥 OpenAPI', '公开行情'])
const positive = value => Number.isFinite(value) && value > 0
const timestamp = value => Number.isSafeInteger(value) && value > 0 && value <= 8.64e15

function validCall(item, now) {
  return typeof item.id === 'string' && /^F\d{6,}$/.test(item.id) &&
    typeof item.symbol === 'string' && !!item.symbol.trim() &&
    ['up','down','sideways'].includes(item.direction) &&
    timestamp(item.createdAt) && item.createdAt <= now && item.basisAt === item.createdAt &&
    Number.isInteger(item.horizonDays) && item.horizonDays >= 1 && item.horizonDays <= MAX_HORIZON_DAYS &&
    timestamp(item.dueAt) && item.dueAt === item.createdAt + item.horizonDays * DAY &&
    Number.isFinite(item.confidence) && item.confidence >= 0.5 && item.confidence <= 1 &&
    Number.isFinite(item.effectiveConfidence) && item.effectiveConfidence >= 0.5 && item.effectiveConfidence <= item.confidence
}

function classify(item) {
  if (item.settledAt < item.dueAt || !['win','loss','flat'].includes(item.outcome)) return 'invalid'
  if (item.settledAt - item.dueAt > DAY || item.late === true) return 'late'
  if ((item.late != null && item.late !== false) || (item.lateByMs != null && item.lateByMs !== 0)) return 'invalid'
  if (item.baseSource !== 'market' || !feeds.has(item.priceSource) || (item.priceWeak != null && item.priceWeak !== false)) return 'weak'
  if (!positive(item.basePrice) || !positive(item.actualPrice)) return 'invalid'
  const target = item.targetPrice
  if (target != null && target !== 0 && (!positive(target) ||
    (item.direction === 'up' && target <= item.basePrice) ||
    (item.direction === 'down' && target >= item.basePrice))) return 'invalid'
  // Replay the existing direction/target/flat rules on a private copy only.
  const copy = { ...item, outcome: null }
  const replay = settleForecast({ items:[copy] }, item.id, {
    price:item.actualPrice, now:item.settledAt, priceSource:item.priceSource,
  })
  if (!replay.ok || copy.outcome !== item.outcome || !Number.isFinite(copy.returnPct) || copy.returnPct !== item.returnPct) return 'invalid'
  return item.outcome === 'flat' ? 'flat' : 'scored'
}

function score(items, field) {
  let total = 0, error = 0, high = 0, misses = 0
  for (const item of items) {
    const p = item[field], hit = item.outcome === 'win'
    total += p
    error += (p - Number(hit)) ** 2
    if (p >= 0.8) {
      high++
      if (!hit) misses++
    }
  }
  return { mean:items.length ? total / items.length : null, brier:items.length ? error / items.length : null, high, misses }
}

export function forecastReview(state, { days, now }) {
  const cutoff = now - days * DAY
  const counts = new Map()
  const rows = new Map(ROLE_IDS.map(role => [role, { role, items:[], open:0, overdue:0, flat:0, weak:0, late:0 }]))
  let invalid = 0, prior = 0
  // Count across roles and the whole ledger before windowing. Never select a
  // favourable copy when two rows disagree on the same forecast identity.
  for (const item of state.items) counts.set(item?.id, (counts.get(item?.id) || 0) + 1)
  for (const item of state.items) {
    const row = rows.get(item?.role)
    if (!row || counts.get(item.id) !== 1 || !validCall(item, now)) { invalid++; continue }
    if (item.outcome === null && item.settledAt === null && item.actualPrice === null && item.returnPct === null) {
      row.open++
      if (item.dueAt <= now) row.overdue++
      continue
    }
    if (!timestamp(item.settledAt) || item.settledAt > now) { invalid++; continue }
    if (item.settledAt < cutoff) { prior++; continue }
    const kind = classify(item)
    if (kind === 'invalid') invalid++
    else if (kind === 'scored') row.items.push(item)
    else row[kind]++
  }
  return { invalid, prior, roles:Array.from(rows.values(), ({ items, ...counts }) => {
    const hits = items.filter(item => item.outcome === 'win').length
    return { ...counts, n:items.length, hits, hitRate:items.length ? hits / items.length : null,
      claimed:score(items, 'confidence'), effective:score(items, 'effectiveConfidence') }
  }) }
}
