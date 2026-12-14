// Evidence scoring: where a claim comes from, how old it is, and how much
// confidence it can actually support.
//
// The point is not to "trust the model more". It is the opposite: a claimed
// confidence is capped by the evidence behind it, so a 0.95 claim on a single
// social-media post becomes 0.50 — below the 0.65 floor an order needs.
//
// The floor used to equal MIN_CONFIDENCE (both 0.60), which meant a proposal
// with zero registered evidence still cleared the gate at exactly 0.60. The
// floor is now strictly below the gate: no evidence cannot buy admission.
//
// Registration also fetches the URL. Only a 2xx page whose text mentions the
// symbol (or at least two title keywords) counts as verified. An unverified
// item keeps half of its tier weight, and if nothing relevant is verified the
// ceiling drops to UNVERIFIED_CAP — still under the gate, so a convincing
// looking URL is not a way to earn trading rights.
import { existsSync, readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { lookup } from 'node:dns/promises'
import { MIN_CONFIDENCE, TARGET_CONFIDENCE } from './constants.js'

export { MIN_CONFIDENCE, TARGET_CONFIDENCE }

let tmpCounter = 0

export const CAP_FLOOR = 0.5
export const CAP_CEILING = 0.95
// Ceiling for evidence that nobody actually fetched. 0.60 < MIN_CONFIDENCE, so
// "unverified" is a constructive refusal of the order gate, not a warning.
export const UNVERIFIED_CAP = 0.6
export const MAX_EVIDENCE = 200
export const MAX_TITLE = 200
export const MAX_SUMMARY = 600
export const VERIFY_TIMEOUT_MS = 8000
export const VERIFY_MAX_BYTES = 256 * 1024

/** Tier: base reliability and how fast the item goes stale, in hours. */
export const TIERS = {
  filing: { base: 0.95, halfLifeH: 720, label: '交易所/监管披露' },
  company: { base: 0.9, halfLifeH: 480, label: '公司公告/IR' },
  wire: { base: 0.8, halfLifeH: 48, label: '通讯社/专业财经' },
  media: { base: 0.6, halfLifeH: 24, label: '门户/一般媒体' },
  social: { base: 0.35, halfLifeH: 6, label: '社交/论坛' },
  internal: { base: 0.3, halfLifeH: 24, label: '模型自身推理' },
  // A host that matched but whose path did not (or a host nobody recognised)
  // lands here: 0.30 is the "no structural signal" floor, not a domain score.
  unknown: { base: 0.3, halfLifeH: 6, label: '来源不明' },
}

/**
 * Host + path. The host alone is not enough: "hkexnews.hk" is a filing venue
 * only under its document tree, and a news portal hosts opinion, video and
 * static assets as well as articles. A host that matches but a path that does
 * not is an unknown source, not a filing.
 */
const DOMAIN_RULES = [
  { host: /(^|\.)hkexnews\.hk$/, path: /\/(listedco|lc)(\/|$)/i, tier: 'filing' },
  { host: /(^|\.)hkex\.com\.hk$/, path: /\/(listedco|lc|news|market-data)(\/|$)/i, tier: 'filing' },
  { host: /(^|\.)sec\.gov$/, path: /\/(archives|edgar|news|litigation|files)(\/|$)/i, tier: 'filing' },
  { host: /(^|\.)(sse|szse)\.com\.cn$/, path: /\/(disclosure|market|news|assortment|services)(\/|$)/i, tier: 'filing' },
  { host: /(^|\.)cninfo\.com\.cn$/, path: /\/(new|disclosure|finalpage|announcement)(\/|$)/i, tier: 'filing' },
  { host: /(^|\.)(reuters|bloomberg|wsj|ft|caixin|yicai|stcn|cls)\.(com|cn|com\.cn)$/, path: /\/(articles?|news|story|stories|markets?|business|technology|world|opinion|content|video|finance|economy|companies)(\/|$)/i, tier: 'wire' },
  { host: /(^|\.)(sina|eastmoney|163|tencent|ifeng|marketwatch|seekingalpha|investing|aastocks|etnet|hket)\.(com|cn|com\.cn|com\.hk)$/, path: /\/(news|article|articles|story|stories|stock|stocks|finance|market|markets|content|a|video|live|fund|money|data)(\/|$)/i, tier: 'media' },
  { host: /(^|\.)(x|twitter|reddit|weibo|xueqiu|youtube|tiktok|telegram|discord)\.(com|cn)?$/, path: /\/(status|statuses|p|comments|thread|threads|watch|video|posts?)(\/|$)/i, tier: 'social' },
]

const SHORTENERS = new Set(['t.co', 'bit.ly', 'tinyurl.com', 't.ly', 'goo.gl', 'ow.ly'])
const MULTI_LEVEL = new Set(['com.hk', 'com.cn', 'co.uk', 'com.au', 'co.jp', 'com.tw', 'co.kr', 'com.sg'])

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'these', 'those', 'are', 'was', 'were',
  'has', 'have', 'had', 'will', 'into', 'over', 'after', 'before', 'its', 'their', 'about',
  'than', 'then', 'they', 'them', 'not', 'but', 'you', 'your', 'our', 'can', 'all', 'more',
  '的', '了', '是', '在', '和', '与', '及', '或', '为', '对', '中',
])

export function hostOf(url) {
  const raw = String(url || '').trim()
  if (!raw) return ''
  try {
    const withScheme = /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`
    return new URL(withScheme).hostname.toLowerCase().replace(/^(www|m|mobile)\./, '')
  } catch {
    return ''
  }
}

/** Path of the URL, with a trailing slash so `/listedco` also matches `/listedco/`. */
function pathOf(url) {
  const raw = String(url || '').trim()
  if (!raw) return ''
  try {
    const withScheme = /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`
    const path = new URL(withScheme).pathname
    return path.endsWith('/') ? path : `${path}/`
  } catch {
    return ''
  }
}

/** Group key: the site, not the article, so one outlet counts once. */
export function siteKey(host) {
  if (!host) return ''
  const parts = host.split('.')
  if (parts.length <= 2) return host
  const lastTwo = parts.slice(-2).join('.')
  if (MULTI_LEVEL.has(lastTwo)) return parts.slice(-3).join('.')
  return lastTwo
}

export function classify({ url, kind }) {
  const wanted = String(kind || '').trim().toLowerCase()
  const explicit = wanted && TIERS[wanted] && wanted !== 'unknown' ? wanted : null
  const host = hostOf(url)
  const path = pathOf(url)
  let byDomain = 'unknown'
  if (host && !SHORTENERS.has(host) && !SHORTENERS.has(siteKey(host))) {
    for (const rule of DOMAIN_RULES) {
      if (!rule.host.test(host)) continue
      if (!rule.path.test(path)) continue
      byDomain = rule.tier
      break
    }
  }
  if (!explicit) return byDomain
  // A caller-declared kind may only LOWER the tier. It used to be able to RAISE
  // it on an unknown host, which turned any URL into "filing" (0.95) and let a
  // self-declared source buy the trading gate. No URL, no tier.
  if (!host) return explicit === 'internal' ? 'internal' : 'unknown'
  if (byDomain === 'unknown') return 'unknown'
  return TIERS[explicit].base <= TIERS[byDomain].base ? explicit : byDomain
}

/** 1.0 when fresh, halving every halfLifeH; unknown ages fade to 5% at worst. */
export function freshness(publishedAt, halfLifeH, now = Date.now()) {
  const at = toMillis(publishedAt)
  if (at === null) return 0.5
  const ageH = (now - at) / 3_600_000
  if (ageH <= 0) return 1
  return Math.max(0.05, 0.5 ** (ageH / halfLifeH))
}

/** Accept epoch millis or an ISO-ish date string; anything else is "no date". */
export function toMillis(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  const text = String(value ?? '').trim()
  if (!text) return null
  if (/^\d{10,13}$/.test(text)) {
    const n = Number(text)
    // 10 digits is epoch seconds (the CLI prints that); 13 is millis.
    return text.length <= 10 ? n * 1000 : n
  }
  const parsed = Date.parse(text)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export function tierBase(tier, model = null) {
  const fallback = TIERS[tier]?.base ?? TIERS.unknown.base
  const learned = Number(model?.tiers?.[tier])
  return Number.isFinite(learned) ? clamp(learned, 0, 1) : fallback
}

/**
 * Score one claim: tier weight × freshness, halved while the URL is unproven.
 * `verified` is stored on the item, so an aggregate never has to re-fetch.
 */
export function scoreEvidence({ url, kind, publishedAt, now, model = null, verified = false }) {
  const tier = classify({ url, kind })
  const spec = TIERS[tier]
  const fresh = freshness(publishedAt, spec.halfLifeH, now)
  const base = tierBase(tier, model)
  return {
    tier,
    tierLabel: spec.label,
    base,
    freshness: fresh,
    score: base * fresh * (verified === true ? 1 : 0.5),
    verified: verified === true,
  }
}

/**
 * Weights for the top sources. The learned model only fits weights 2 and 3 (the
 * first source is the reference at 1.0); a model whose weights are all zero or
 * junk falls back to a flat mean instead of silently dropping every source
 * except the best one.
 */
function weightsOf(model) {
  const raw = Array.isArray(model?.weights) && model.weights.length === 3 ? model.weights.map(Number) : [1, 0.6, 0.4]
  const safe = raw.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0))
  return safe.reduce((sum, weight) => sum + weight, 0) > 0 ? safe : [1, 1, 1]
}

function weightedBase(top, weights) {
  let sum = 0
  let weightSum = 0
  top.forEach((item, index) => {
    sum += item.score * weights[index]
    weightSum += weights[index]
  })
  return weightSum > 0 ? sum / weightSum : 0
}

/** One item -> the numbers aggregate() needs, using the persisted classification. */
function scoredItem(item, { now, model, symbol }) {
  // The stored tier is authoritative: the URL does not change, so re-classifying
  // on every read would let a later rule edit rewrite history. Old stores without
  // a tier are migrated here, once, from their URL.
  const tier = TIERS[item.tier] ? item.tier : classify({ url: item.url, kind: item.kind })
  const spec = TIERS[tier]
  const fresh = freshness(item.publishedAt, spec.halfLifeH, now)
  const verified = item.verified === true
  // Account-level evidence (no symbol) is about the market, not about this name:
  // it counts for one symbol at 0.7 of its weight, and the used[] row says so.
  const scoped = symbol && !item.symbol ? 'account' : 'symbol'
  const base = tierBase(tier, model)
  // Prefer the score stored at registration so the receipt ("0.95") and every later
  // aggregate agree; only the decay since then is recomputed. Stores written by an
  // older release have no score and are recomputed here, which is the migration path.
  let score
  const storedScore = Number(item.score)
  const storedFresh = Number(item.freshness)
  if (Number.isFinite(storedScore) && storedScore > 0 && Number.isFinite(storedFresh) && storedFresh > 0) {
    score = (storedScore / storedFresh) * fresh
    // A store written while the URL check was still pending carries the 0.5
    // unverified penalty; once the item is verified, drop that half rather than keep
    // the stale number forever.
    if (verified && score < base * fresh * 0.75) score = base * fresh
  } else {
    score = base * fresh * (verified ? 1 : 0.5)
  }
  score *= scoped === 'account' ? 0.7 : 1
  return {
    id: item.id,
    site: siteKey(hostOf(item.url)) || `kind:${tier}`,
    tier,
    tierLabel: spec.label,
    freshness: fresh,
    score,
    verified,
    scoped,
    direction: String(item.direction || 'neutral').toLowerCase(),
  }
}

/**
 * Aggregate independent sources into one strength value, then into the highest
 * confidence they can support.
 *
 * S = weighted mean of the top three distinct sites
 *   + up to 0.10 for independent corroboration
 *   - 0.20 when sources disagree on direction
 * cap = 0.50 + 0.45 × S   → no evidence = 0.50 (below the order gate), top-tier
 * corroborated evidence = ~0.95 (the ceiling).
 *
 * The mean is the real weighted mean; the old `max(top1, mean)` made the fitted
 * weights dead code, because the best single source always won.
 *
 * Evidence scoping: an item tagged with a pipelineId belongs to that pipeline's
 * research. `scope` makes aggregate() count only market-level items plus the
 * caller's own — one team's work no longer silently raises another team's cap.
 */
export function aggregate(items, { now = Date.now(), symbol = null, model = null, scope = null, verificationDisabled = false } = {}) {
  const wanted = scope ? String(scope).trim().toUpperCase() : null
  const relevant = (items || []).filter((item) => {
    if (wanted && item.pipelineId && String(item.pipelineId).toUpperCase() !== wanted) return false
    return symbol ? !item.symbol || item.symbol === symbol : true
  })
  if (!relevant.length) {
    return { strength: 0, cap: CAP_FLOOR, independent: 0, conflict: false, used: [], verifiedShare: 0, unverified: 0 }
  }

  const bestBySite = new Map()
  for (const item of relevant) {
    const candidate = scoredItem(item, { now, model, symbol })
    const current = bestBySite.get(candidate.site)
    if (!current || candidate.score > current.score) bestBySite.set(candidate.site, candidate)
  }

  const ranked = [...bestBySite.values()].sort((a, b) => b.score - a.score)
  const top = ranked.slice(0, 3)
  const base = weightedBase(top, weightsOf(model))
  const bonusMax = Number.isFinite(model?.independentBonus) ? model.independentBonus : 0.1
  const bonusStep = Number.isFinite(model?.independentStep) ? model.independentStep : 0.03
  const bonus = Math.min(bonusMax, bonusStep * Math.max(0, ranked.length - 1))
  const penalty = Number.isFinite(model?.conflictPenalty) ? model.conflictPenalty : 0.2

  const directions = new Set(ranked.map((item) => item.direction).filter((d) => d === 'bullish' || d === 'bearish'))
  const conflict = directions.size > 1
  const strength = clamp(base + bonus - (conflict ? penalty : 0), 0, 1)

  const verifiedCount = ranked.filter((item) => item.verified).length
  let cap = capFor(strength, model)
  let unverifiedCap = false
  if (!verifiedCount && !verificationDisabled) {
    // Nothing here was actually fetched and matched. That is a pile of claims,
    // not evidence: cap it below MIN_CONFIDENCE (0.65) so inventing URLs, titles
    // or kinds can never buy a live order. The gate needs one verified document,
    // not a better-sounding citation.
    //
    // `verificationDisabled` is the explicit opt-out (config.verifyEvidence=false):
    // with no network there is nothing to fetch, so capping every source would
    // make paper trading impossible. The halved score still applies.
    cap = Math.min(cap, UNVERIFIED_CAP)
    unverifiedCap = true
  }

  return {
    strength,
    cap,
    independent: ranked.length,
    conflict,
    verifiedShare: ranked.length ? Number((verifiedCount / ranked.length).toFixed(4)) : 0,
    unverified: ranked.length - verifiedCount,
    unverifiedCap,
    used: ranked.map((item) => ({
      id: item.id,
      site: item.site,
      tier: item.tier,
      score: Number(item.score.toFixed(3)),
      freshness: Number(Number(item.freshness).toFixed(4)),
      direction: item.direction || 'neutral',
      verified: item.verified,
      scoped: item.scoped,
    })),
  }
}

export function capFor(strength, model = null) {
  const floor = Number.isFinite(model?.capFloor) ? model.capFloor : CAP_FLOOR
  // 0.45 of span so the ceiling (0.95) stays reachable from the 0.50 floor.
  const span = Number.isFinite(model?.capSpan) ? model.capSpan : 0.45
  return clamp(floor + span * clamp(strength, 0, 1), floor, CAP_CEILING)
}

/**
 * Resolve explicit evidence ids against the store.
 *
 * The old lookup silently dropped unknown ids, so `evidenceIds: ["E999999"]`
 * produced an empty pool that still scored the 0.60 floor and passed the gate:
 * inventing a citation was free. Unknown ids are returned for the caller to reject.
 */
export function resolveIds(state, ids) {
  const wanted = (Array.isArray(ids) ? ids : [])
    .map((id) => String(id).trim().toUpperCase())
    .filter(Boolean)
  const items = []
  const unknown = []
  for (const id of wanted) {
    const item = state.items.find((entry) => entry.id === id)
    if (item) items.push(item)
    else unknown.push(id)
  }
  return { items, unknown }
}

/**
 * Re-score an evidence snapshot (what a proposal stored at decision time) under
 * a candidate model. Snapshots keep tier + freshness, not the old base, so the
 * learned tier weights can be tested against history.
 *
 * Legacy snapshots have no `verified` field and keep full weight: there is no
 * page left to check, so halving them would just relabel history. A snapshot that
 * explicitly says false keeps half, matching aggregate().
 */
export function capFromSnapshot(snapshot, model = null) {
  const items = Array.isArray(snapshot) ? snapshot : []
  if (!items.length) return { strength: 0, cap: capFor(0, model), independent: 0, conflict: false }
  const bestBySite = new Map()
  for (const item of items) {
    const tier = TIERS[item.tier] ? item.tier : 'unknown'
    const fresh = Number.isFinite(Number(item.freshness)) ? clamp(Number(item.freshness), 0, 1) : 0.5
    const score = tierBase(tier, model) * fresh * (item.verified === false ? 0.5 : 1)
    const site = item.site || `kind:${tier}`
    const candidate = { tier, score, site, verified: item.verified === true, direction: String(item.direction || 'neutral').toLowerCase() }
    const current = bestBySite.get(site)
    if (!current || candidate.score > current.score) bestBySite.set(site, candidate)
  }
  const ranked = [...bestBySite.values()].sort((a, b) => b.score - a.score)
  const base = weightedBase(ranked.slice(0, 3), weightsOf(model))
  const bonusMax = Number.isFinite(model?.independentBonus) ? model.independentBonus : 0.1
  const bonusStep = Number.isFinite(model?.independentStep) ? model.independentStep : 0.03
  const bonus = Math.min(bonusMax, bonusStep * Math.max(0, ranked.length - 1))
  const directions = new Set(ranked.map((item) => item.direction).filter((d) => d === 'bullish' || d === 'bearish'))
  const conflict = directions.size > 1
  const penalty = Number.isFinite(model?.conflictPenalty) ? model.conflictPenalty : 0.2
  const strength = clamp(base + bonus - (conflict ? penalty : 0), 0, 1)
  let cap = capFor(strength, model)
  const declared = items.filter((item) => typeof item.verified === 'boolean')
  if (declared.length && !declared.some((item) => item.verified === true)) cap = Math.min(cap, UNVERIFIED_CAP)
  return { strength, cap, independent: ranked.length, conflict }
}

/**
 * A calibration nudge from settled forecasts: an agent that keeps being wrong
 * does not get to keep claiming 0.9.
 */
export function calibrationDelta(stats) {
  if (!stats || !Number.isFinite(stats.settled) || stats.settled < 5) return 0
  if (stats.hitRate >= 0.7) return 0.03
  if (stats.hitRate < 0.5) return -0.05
  return 0
}

/**
 * Decide what confidence an action may actually carry.
 * @returns {{ok:true, effective:number, cap:number, clamped:boolean} | {ok:false, code:string, message:string}}
 */
export function resolveConfidence(claimed, { cap, min = MIN_CONFIDENCE, delta = 0 } = {}) {
  const value = Number(claimed)
  if (!Number.isFinite(value) || value <= 0 || value > 1) {
    return { ok: false, code: 'BAD_CONFIDENCE', message: '置信度必须是 0~1 之间的小数（例如 0.72）。' }
  }
  // No cap means "no evidence supplied": that has to floor the ceiling, not
  // produce NaN (NaN stayed `ok:true` and every comparison against it was false).
  const base = Number.isFinite(Number(cap)) ? Number(cap) : CAP_FLOOR
  const ceiling = clamp(base + delta, CAP_FLOOR, CAP_CEILING)
  if (value < min) {
    return {
      ok: false,
      code: 'CONFIDENCE_TOO_LOW',
      cap: ceiling,
      floor: min,
      effective: Math.min(value, ceiling),
      message: `置信度 ${(value * 100).toFixed(0)}% 低于下限 ${(min * 100).toFixed(0)}%；证据不足时不要强行交易，先补充或核验来源。`,
    }
  }
  const effective = Math.min(value, ceiling)
  if (effective < min) {
    return {
      ok: false,
      code: 'CONFIDENCE_UNSUPPORTED',
      cap: ceiling,
      floor: min,
      effective,
      message: `证据只能支撑 ${(ceiling * 100).toFixed(0)}% 的置信度，低于 ${(min * 100).toFixed(0)}% 下限；先补更强的来源（交易所披露/公司公告/两家以上独立媒体）再来。`,
    }
  }
  return { ok: true, effective, cap: ceiling, clamped: effective < value }
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v))
}

// ------------------------------------------------------------ url verification

const ENTITIES = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&#34;': '"', '&nbsp;': ' ',
}

/** Strip markup, entities and case so a claim can be matched against the text. */
function plainText(html) {
  return String(html || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39|#34);/gi, (match) => ENTITIES[match.toLowerCase()] || ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** Title -> the words worth looking for, deduped, 2 characters or longer. */
function claimKeywords(title) {
  const seen = new Set()
  const words = []
  for (const raw of String(title || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    const word = raw.trim()
    if (word.length < 2 || STOPWORDS.has(word) || seen.has(word)) continue
    seen.add(word)
    words.push(word)
    if (words.length >= 24) break
  }
  return words
}

function escapeRe(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Does the page mention the code? "700" must not match inside "17000". */
function symbolMentioned(body, symbol) {
  const raw = String(symbol || '').trim().toUpperCase().split('.')[0]
  if (!raw) return false
  const code = escapeRe(raw.toLowerCase())
  if (new RegExp(`(^|[^a-z0-9])0*${code}([^a-z0-9]|$)`, 'i').test(body)) return true
  if (/^\d+$/.test(raw)) {
    const padded = raw.padStart(5, '0')
    if (new RegExp(`(^|[^0-9])${padded}([^0-9]|$)`).test(body)) return true
  }
  return false
}

/** Verified when the page is about the symbol, or contains >= 2 title keywords. */
function claimMentioned(body, { symbol, title }) {
  if (symbolMentioned(body, symbol)) return true
  const words = claimKeywords(title)
  if (words.length < 2) return false
  let hits = 0
  for (const word of words) if (body.includes(word)) hits += 1
  return hits >= 2
}

function charsetOf(contentType) {
  const match = /charset=([\w-]+)/i.exec(String(contentType || ''))
  if (!match) return 'utf-8'
  const charset = match[1].toLowerCase()
  const known = ['utf-8', 'utf8', 'gbk', 'gb2312', 'gb18030', 'big5', 'iso-8859-1', 'windows-1252']
  return known.includes(charset) ? charset : 'utf-8'
}

/** Read at most maxBytes from the response body, then drop the connection. */
async function readHead(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text()
    return String(text || '').slice(0, maxBytes)
  }
  const reader = res.body.getReader()
  const chunks = []
  let bytes = 0
  try {
    while (bytes < maxBytes) {
      const { done, value } = await reader.read()
      if (done || !value) break
      const slice = value.length > maxBytes - bytes ? value.subarray(0, maxBytes - bytes) : value
      chunks.push(slice)
      bytes += slice.length
    }
  } catch {
    // A dropped connection still leaves the first chunks; check what arrived.
  } finally {
    try {
      await reader.cancel()
    } catch {
      // already closed
    }
  }
  const merged = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  return new TextDecoder(charsetOf(res.headers.get('content-type')), { fatal: false }).decode(merged)
}

/**
 * Fetch the page a claim points at and check that it is about what was claimed.
 * Never throws: verification is a scoring input, not a registration gate.
 * @returns {Promise<{verified:boolean, reason:string}>}
 */
function isPrivateV4(a, b) {
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0) return true
  if (a === 198 && (b === 18 || b === 19 || b === 51)) return true
  if (a === 203 && b === 0) return true
  if (a >= 224) return true
  return false
}

function isPrivateHost(hostname) {
  // A trailing dot is a valid absolute-DNS spelling ('localhost.'), and the old
  // check missed it. Normalize before every comparison.
  const host = String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  if (host.includes(':')) {
    if (host === '::1' || host === '::') return true
    // Link-local, unique-local, and multicast IPv6.
    if (host.startsWith('fe80') || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('ff')) return true
    // IPv4-mapped IPv6, dotted form (::ffff:127.0.0.1).
    const mapped = /^::ffff:(.+)$/.exec(host)
    if (mapped) {
      const rest = mapped[1]
      if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(rest)) return isPrivateHost(rest)
      // Hex form: ::ffff:7f00:1
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest)
      if (hex) {
        const hi = parseInt(hex[1], 16)
        return isPrivateV4((hi >> 8) & 0xff, hi & 0xff)
      }
    }
    return false
  }
  // A single-label host (including decimal/hex IPv4 encodings such as
  // http://2130706433) is not a public DNS name; resolve-by-fetch could still
  // reach 127.0.0.1, so refuse it rather than guess.
  if (!host.includes('.')) return true
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!ipv4) return false
  return isPrivateV4(Number(ipv4[1]), Number(ipv4[2]))
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const XLSX_MAX_BYTES = 2 * 1024 * 1024

function isHkexWorkbook(url) {
  const u = new URL(url)
  return u.protocol === 'https:' && !u.port && ['www.hkexnews.hk', 'www1.hkexnews.hk', 'hkexnews.hk'].includes(u.hostname) &&
    /^\/listedco\/listconews\/sehk\/\d{4}\/\d{4}\/[^/]+\.xlsx$/i.test(u.pathname)
}

async function readWorkbook(res) {
  if (Number(res.headers.get('content-length')) > XLSX_MAX_BYTES || !res.body) return null
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      size += value.byteLength
      if (size > XLSX_MAX_BYTES) return null
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => {}) }
}

export async function verifyEvidenceUrl(url, { symbol = null, title = null, timeoutMs = VERIFY_TIMEOUT_MS } = {}) {
  const target = String(url || '').trim()
  if (!target) return { verified: false, reason: 'no-url' }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || VERIFY_TIMEOUT_MS))
  // Verification must never keep the tool process alive on its own.
  if (typeof timer.unref === 'function') timer.unref()
  try {
    let current = target
    let res = null
    // Follow redirects manually so a public URL cannot bounce the request into
    // the machine's own network (cloud metadata, admin panels, localhost).
    for (let hop = 0; hop < 4; hop += 1) {
      const parsed = new URL(current)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { verified: false, reason: 'bad-scheme' }
      if (isPrivateHost(parsed.hostname)) return { verified: false, reason: 'private-host' }
      // String checks alone miss public DNS names that resolve to loopback
      // (localtest.me) and DNS-rebinding tricks. Resolve every address and
      // reject the request if any of them is private.
      const resolved = await Promise.race([
        lookup(parsed.hostname, { all: true, verbatim: true }).catch(() => []),
        new Promise((resolve) => setTimeout(() => resolve([]), 4000)),
      ])
      if (!resolved.length || resolved.some((row) => isPrivateHost(row.address))) {
        return { verified: false, reason: 'private-host' }
      }
      res = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': 'Mozilla/5.0 (compatible; longbridge-trader evidence check)',
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
        },
      })
      if (res.status < 300 || res.status >= 400) break
      const location = res.headers.get('location')
      if (!location) break
      current = new URL(location, current).href
    }
    if (!res.ok) return { verified: false, reason: `http-${res.status}` }
    const type = String(res.headers.get('content-type') || '').toLowerCase()
    if (type.split(';')[0].trim() === XLSX_MIME || [target, current].some(url => /\.xlsx(?:[?#]|$)/i.test(url))) {
      if (!isHkexWorkbook(target) || !isHkexWorkbook(current) || res.status !== 200) return { verified: false, reason: 'xlsx-source-unsupported' }
      const bytes = await readWorkbook(res)
      if (!bytes) return { verified: false, reason: 'xlsx-size-limit' }
      try {
        const { extractXlsxText } = await import('./evidence-xlsx.js')
        const text = extractXlsxText(bytes)
        return symbolMentioned(text, symbol) ? { verified: true, reason: 'xlsx-symbol-match' } : { verified: false, reason: 'content-mismatch' }
      } catch { return { verified: false, reason: 'xlsx-invalid' } }
    }
    if (type.includes('pdf') || type.includes('octet-stream')) return { verified: false, reason: 'pdf-or-binary' }
    const body = plainText(await readHead(res, VERIFY_MAX_BYTES))
    if (!body) return { verified: false, reason: 'empty-body' }
    if (claimMentioned(body, { symbol, title })) return { verified: true, reason: 'content-match' }
    return { verified: false, reason: 'content-mismatch' }
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return { verified: false, reason: 'timeout' }
    return { verified: false, reason: 'no-network' }
  } finally {
    clearTimeout(timer)
  }
}

// ---------------------------------------------------------------- storage

export function defaultEvidenceState() {
  return { version: 1, seq: 0, items: [] }
}

export function loadEvidence(file) {
  try {
    if (!existsSync(file)) return { file, state: defaultEvidenceState(), recovered: null, missing: true }
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || !Array.isArray(raw.items)) throw new Error('bad shape')
    // Old items carry no verified/kind/tier fields; they stay as they are and are
    // read through the same defaults aggregate() applies (unverified, unknown).
    return { file, state: { version: 1, seq: Number(raw.seq) || 0, items: raw.items }, recovered: null }
  } catch {
    const recovered = `${file}.corrupt-${Date.now()}`
    try {
      renameSync(file, recovered)
    } catch {
      // keep going with a clean state
    }
    return { file, state: defaultEvidenceState(), recovered }
  }
}

export function saveEvidence(file, state) {
  try {
    mkdirSync(dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}

/**
 * Register one source. Registration is synchronous (the tool layer expects an id
 * in the same tick); the URL check runs in the background and updates
 * item.verified / item.score when it finishes. `result.verification` resolves to
 * the outcome, and addVerifiedEvidence() awaits it for callers that persist the
 * item afterwards.
 *
 * @param {{pipelineId?: string|null, verify?: boolean, settings?: object}} [input]
 *   pipelineId scopes the item to one pipeline (a team's own research). Blank
 *   means market-level/human evidence, which every pipeline may count.
 *   verify=false (or settings.verifyEvidence=false) turns the fetch off; the item
 *   is then registered as unverified, never as trusted by default.
 */
export function addEvidence(
  state,
  {
    symbol,
    url,
    title,
    summary,
    publishedAt,
    direction,
    kind,
    now = Date.now(),
    pipelineId = null,
    verify = true,
    settings = null,
  },
) {
  const text = String(title || '').trim()
  if (!text) return { ok: false, code: 'TITLE_REQUIRED', message: '标题不能为空：至少写清楚「哪家媒体/机构、什么结论」。' }
  if (text.length > MAX_TITLE) return { ok: false, code: 'TITLE_TOO_LONG', message: `标题超过 ${MAX_TITLE} 字。` }
  const digest = String(summary || '').trim()
  if (digest.length > MAX_SUMMARY) return { ok: false, code: 'SUMMARY_TOO_LONG', message: `摘要超过 ${MAX_SUMMARY} 字。` }

  const symbolCode = symbol ? String(symbol).trim().toUpperCase() : null
  const scope = pipelineId ? String(pipelineId).trim().toUpperCase() : null
  const dir = String(direction || 'neutral').toLowerCase()
  if (!['bullish', 'bearish', 'neutral'].includes(dir)) {
    return { ok: false, code: 'BAD_DIRECTION', message: 'direction 只能是 bullish / bearish / neutral。' }
  }
  // A publication time in the future is not freshness, it is a bypass: freshness()
  // returns 1 for any negative age, so "2030-01-01" would never decay.
  const rawPublished = toMillis(publishedAt)
  const clampedPublished = rawPublished === null ? null : Math.min(rawPublished, now)
  const clockSkew = rawPublished !== null && rawPublished > now + 3_600_000
  const wantedKind = String(kind || '').trim().toLowerCase()
  const scored = scoreEvidence({ url, kind: wantedKind, publishedAt: clampedPublished, now })

  // Same URL twice is a duplicate, not corroboration.
  const normalised = String(url || '').trim().toLowerCase()
  // One article can legitimately cover two names (an index note, a peer
  // comparison); it is only a duplicate for the same symbol and pipeline.
  if (
    normalised &&
    state.items.some(
      (item) =>
        String(item.url || '').toLowerCase() === normalised &&
        (item.symbol || null) === symbolCode &&
        (item.pipelineId || null) === scope,
    )
  ) {
    return { ok: false, code: 'DUPLICATE', message: '这条来源已经为同一标的登记过；不同媒体转载同一篇不算新证据。' }
  }
  if (state.items.length >= MAX_EVIDENCE) {
    return { ok: false, code: 'EVIDENCE_FULL', message: `证据超过 ${MAX_EVIDENCE} 条上限，先清理过期的。` }
  }

  state.seq += 1
  const item = {
    id: `E${String(state.seq).padStart(6, '0')}`,
    symbol: symbolCode,
    // Which pipeline's research this is. null = market-level (counts for all).
    pipelineId: scope,
    url: String(url || '').trim() || null,
    // Persisted classification: kind is what the caller claimed, tier/path are
    // what the URL actually earned. Re-deriving them on read is what let the
    // registration receipt and the next aggregate disagree.
    kind: TIERS[wantedKind] ? wantedKind : null,
    path: pathOf(url) || null,
    title: text,
    summary: digest || null,
    direction: dir,
    publishedAt: clampedPublished,
    publishedAtClamped: clockSkew,
    addedAt: now,
    ...scored,
    verified: false,
    verifyNote: 'pending',
  }
  state.items.push(item)

  const enabled = verify !== false && settings?.verifyEvidence !== false
  if (!item.url || !enabled) {
    item.verifyNote = item.url ? 'verify-disabled' : 'no-url'
    return {
      ok: true,
      item,
      verified: false,
      verifyNote: item.verifyNote,
      verification: Promise.resolve({ verified: false, reason: item.verifyNote }),
    }
  }

  const verification = verifyEvidenceUrl(item.url, { symbol: item.symbol, title: item.title })
    .then((check) => {
      item.verified = check.verified === true
      item.verifyNote = check.reason
      // Re-score in place so the receipt and every later aggregate agree on the
      // same number instead of one saying 0.95 and the other 0.475.
      const spec = TIERS[item.tier] || TIERS.unknown
      item.freshness = freshness(item.publishedAt, spec.halfLifeH, Date.now())
      item.base = tierBase(item.tier)
      item.score = item.base * item.freshness * (item.verified ? 1 : 0.5)
      return check
    })
    .catch(() => ({ verified: false, reason: 'verify-error' }))
  return { ok: true, item, verified: false, verifyNote: 'pending', verification }
}

/** addEvidence() plus the URL check, for callers that persist the item after. */
export async function addVerifiedEvidence(state, input = {}) {
  const result = addEvidence(state, input)
  if (!result.ok) return result
  const check = await result.verification
  result.verified = result.item.verified === true
  result.verifyNote = check?.reason || result.item.verifyNote
  return result
}

export function dropEvidence(state, id) {
  const index = state.items.findIndex((item) => item.id === id)
  if (index < 0) return { ok: false, code: 'NOT_FOUND', message: `没有证据 ${id}。` }
  const [removed] = state.items.splice(index, 1)
  return { ok: true, item: removed }
}

/** How many evidence items each scope holds, for per-pipeline attribution. */
export function scopeCounts(items) {
  const counts = { global: 0 }
  for (const item of items || []) {
    const scope = item.pipelineId ? String(item.pipelineId).toUpperCase() : 'global'
    counts[scope] = (counts[scope] || 0) + 1
  }
  return counts
}
