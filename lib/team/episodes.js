// Read-only evidence derived from position accounting and independently bound fills.
import { indexUnique, stableDigest } from './ledger-integrity.js'

const finite = value => typeof value === 'number' && Number.isFinite(value)
const near = (actual, expected) => Math.abs(actual - expected) <= Math.max(0.01, Math.abs(expected) * 1e-8)
const filled = order => order.status === 'Filled' || Number(order.filledQuantity) > 0
const recognizedProtection = event => typeof event?.id === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(event.id) &&
  ['guard', 'watchdog'].includes(event.source) && typeof event.reason === 'string' && event.reason.length > 0
const strategyOf = intent => intent?.strategyVersion && intent.strategyDigest
  ? { version: intent.strategyVersion, digest: intent.strategyDigest }
  : null
const sameStrategy = (a, b) => (a?.version ?? null) === (b?.version ?? null) &&
  (a?.digest ?? null) === (b?.digest ?? null)

function verifyIntent(order, at, pipeline, lookups, matched) {
  const intent = lookups.intents.get(order.teamIntentKey)
  const cycle = lookups.cycles.get(lookups.bindings.get(order.teamIntentKey)?.fence)
  if (!intent || !cycle || intent.state !== 'completed' || intent.pipeline !== pipeline || order.pipeline !== pipeline ||
      intent.orderId !== order.id || lookups.ids.get(order.id) !== order || lookups.fillKeys.get(order.teamIntentKey) !== order ||
      !order.ticketId || !intent.ticketKey.startsWith(`${pipeline}:${order.ticketId}:`) || intent.currency !== order.currency ||
      cycle.pipeline !== pipeline || cycle.slot !== intent.slot || cycle.digest !== intent.digest ||
      !finite(cycle.finishedAt) || !finite(intent.createdAt) || at < intent.createdAt || at > cycle.finishedAt ||
      intent.createdAt < cycle.startedAt || intent.createdAt >= cycle.endAt ||
      (intent.symbol != null && (intent.symbol !== order.symbol || intent.side !== order.side || intent.quantity !== order.quantity))) return null

  matched.add(intent.ticketKey)
  return { intent, cycle }
}

function verifiedProtection(order, pipeline, lookups) {
  const event = order.teamProtection
  return order.pipeline === pipeline && order.side === 'Sell' && !order.ticketId && !order.teamIntentKey &&
    lookups.ids.get(order.id) === order && recognizedProtection(event) &&
    lookups.protections.get(event.id) === event ? event : null
}

function newEpisode(pipeline, order, at, provenance) {
  return {
    pipeline, symbol: order.symbol, currency: order.currency, digest: provenance?.intent.digest ?? null,
    strategy: strategyOf(provenance?.intent), openedAt: at, quantity: 0, cost: 0, buyCost: 0,
    sellNet: 0, pnl: 0, fees: 0, orderIds: [], cycleIds: new Set(), protectionEvents: [], issue: null,
  }
}

function mark(episode, code, blocking = false) {
  if (!episode.issue || (blocking && !episode.issue.blocking)) episode.issue = { reason: code, blocking }
}

function issueFor(episode, at, issue = episode.issue) {
  return { symbol: episode.symbol, digest: episode.digest, openedAt: episode.openedAt, closedAt: at, orderCount: episode.orderIds.length, ...issue }
}

function closedEpisode(episode, closedAt) {
  const row = {
    pipeline: episode.pipeline, symbol: episode.symbol, currency: episode.currency, digest: episode.digest,
    ...(episode.strategy ? { strategy: episode.strategy } : {}), openedAt: episode.openedAt, closedAt,
    orderIds: episode.orderIds, cycleIds: [...episode.cycleIds], buyCost: episode.buyCost,
    netProceeds: episode.sellNet, fees: episode.fees, netPnl: episode.pnl, netReturn: episode.pnl / episode.buyCost,
    ...(episode.protectionEvents.length ? { protectionEvents: episode.protectionEvents } : {}),
  }
  return { ...row, episodeId: stableDigest(row) }
}

function replaySymbol({ pipeline, symbol, rows, adjustments, held, short, lookups, matched }) {
  const episodes = []
  const excluded = []
  let episode = null
  let last = -Infinity
  let adjustmentIndex = 0
  const events = adjustments.map(row => ({ ...row, time: Date.parse(row.at) })).sort((a, b) => a.time - b.time)
  const badAdjustment = events.some(row => !finite(row.time))
  const stop = (reason, at) => {
    const issue = { reason, blocking: true }
    excluded.push(episode ? issueFor(episode, null, issue) : {
      symbol, openedAt: finite(at) ? at : null, closedAt: null, orderCount: rows.length, ...issue,
    })
    return { episodes, excluded, open: null }
  }

  function advanceAdjustments(until) {
    while (adjustmentIndex < events.length && events[adjustmentIndex].time <= until) {
      const event = events[adjustmentIndex++]
      if (!episode) continue
      mark(episode, 'CORPORATE_ACTION')
      if (event.kind === 'dividend') continue
      if (event.kind !== 'split' || !finite(event.ratio) || event.ratio <= 0) return false
      const quantity = Math.round(episode.quantity * event.ratio * 1e6) / 1e6
      if (!(quantity > 0) || !finite(quantity)) return false
      episode.cost = (episode.cost / episode.quantity / event.ratio) * quantity
      episode.quantity = quantity
    }
    return true
  }

  if (badAdjustment) return stop('CORPORATE_ACTION', null)
  for (const order of rows) {
    const at = Date.parse(order.filledAt)
    const q = order.filledQuantity, price = order.avgFillPrice, fee = order.fees?.total
    // If the physical quantity cannot be established, no later flat point is safe.
    if (!finite(at) || at < last || order.mode !== 'paper' || (order.book ?? 'paper') !== 'paper' ||
        order.effect || order.status !== 'Filled' || !Number.isSafeInteger(q) || q <= 0 || q !== order.quantity ||
        !finite(price) || price <= 0 || !finite(fee) || fee < 0 ||
        !['Buy', 'Sell'].includes(order.side) || !finite(order.notional) || !near(order.notional, q * price)) {
      return stop('UNVERIFIED_OR_MIXED_FILL', at)
    }
    if (!advanceAdjustments(at)) return stop('CORPORATE_ACTION', at)
    const provenance = order.orderType === 'MO' ? verifyIntent(order, at, pipeline, lookups, matched) : null
    const protection = order.orderType === 'MO' ? verifiedProtection(order, pipeline, lookups) : null
    if (!episode) {
      if (order.side !== 'Buy') return stop('MISSING_OPEN', at)
      episode = newEpisode(pipeline, order, at, provenance)
      if (events[adjustmentIndex - 1]?.time === at) mark(episode, 'CORPORATE_ACTION')
    }
    if (episode.currency !== order.currency) return stop('CURRENCY_MISMATCH', at)
    if (provenance) {
      if (provenance.cycle.state !== 'done') mark(episode, 'UNFINISHED_CYCLE')
      if (episode.digest !== provenance.intent.digest || !sameStrategy(episode.strategy, strategyOf(provenance.intent))) {
        mark(episode, 'MIXED_CONFIG_VERSION')
      }
      episode.cycleIds.add(provenance.intent.slot)
    } else if (protection) {
      episode.protectionEvents.push(protection)
    } else {
      mark(episode, 'UNVERIFIED_OR_MIXED_FILL')
    }
    last = at
    episode.orderIds.push(order.id)
    episode.fees += fee
    if (order.side === 'Buy') {
      episode.quantity += q
      episode.cost += q * price + fee
      episode.buyCost += q * price + fee
      continue
    }
    if (q > episode.quantity) return stop('MISSING_OPEN_OR_SHORT', at)
    const basis = episode.cost * q / episode.quantity
    const realized = q * price - fee - basis
    if (!finite(order.realizedPnl) || !near(order.realizedPnl, realized) ||
        ((provenance || protection) && (!finite(order.realizedByPipeline?.[pipeline]) ||
          !near(order.realizedByPipeline[pipeline], realized)))) {
      mark(episode, 'PNL_MISMATCH', true)
    }
    episode.cost -= basis
    episode.quantity -= q
    episode.sellNet += q * price - fee
    episode.pnl += realized
    if (episode.quantity === 0) {
      if (episode.issue) excluded.push(issueFor(episode, at))
      else episodes.push(closedEpisode(episode, at))
      episode = null
    }
  }

  if (!advanceAdjustments(Infinity)) return stop('CORPORATE_ACTION', last)
  if (short || (episode ? (!held || (held.book ?? 'paper') !== 'paper' || held.currency !== episode.currency ||
      held.quantity !== episode.quantity || !finite(held.avgCost) || !near(held.avgCost * held.quantity, episode.cost) ||
      (!episode.issue && held.pipeline !== pipeline)) : !!held)) {
    return stop('POSITION_RECONCILIATION', null)
  }
  if (episode?.issue) excluded.push(issueFor(episode, null))
  const open = episode ? { symbol, currency: episode.currency, quantity: episode.quantity, openedAt: episode.openedAt, orderCount: episode.orderIds.length } : null
  return { episodes, excluded, open }
}

export function buildLearningReport(facts, ledger, pipeline, ledgerProblem = null) {
  if (!/^PL\d{6,}$/.test(pipeline) || ledger?.version !== 3 || !Array.isArray(ledger.orders) ||
      !ledger.positions || !ledger.shorts || !Array.isArray(ledger.adjustments)) {
    throw new Error('Invalid pipeline or version 3 paper ledger')
  }
  const lookups = {
    intents: indexUnique(facts.intents, 'ticketKey'), bindings: indexUnique(facts.bindings, 'ticketKey'),
    cycles: indexUnique(facts.cycles, 'fence'), ids: indexUnique(ledger.orders, 'id'),
    fillKeys: indexUnique(ledger.orders, 'teamIntentKey'),
    protections: indexUnique(ledger.orders.map(order => order.teamProtection).filter(Boolean), 'id'),
  }
  const bySymbol = new Map()
  const symbols = new Set()
  for (const order of ledger.orders) {
    if (!filled(order)) continue
    if (!bySymbol.has(order.symbol)) bySymbol.set(order.symbol, [])
    bySymbol.get(order.symbol).push(order)
    if (order.pipeline === pipeline) symbols.add(order.symbol)
  }
  for (const positions of [ledger.positions, ledger.shorts]) {
    for (const [symbol, position] of Object.entries(positions)) if (position.pipeline === pipeline) symbols.add(symbol)
  }
  const byAdjustment = new Map()
  for (const row of ledger.adjustments) {
    if (!byAdjustment.has(row.symbol)) byAdjustment.set(row.symbol, [])
    byAdjustment.get(row.symbol).push(row)
  }
  const matched = new Set(), episodes = [], excluded = [], open = []
  for (const symbol of [...symbols].sort()) {
    const result = replaySymbol({
      pipeline, symbol, rows: bySymbol.get(symbol) || [], adjustments: byAdjustment.get(symbol) || [],
      held: ledger.positions[symbol], short: ledger.shorts[symbol], lookups, matched,
    })
    episodes.push(...result.episodes)
    excluded.push(...result.excluded)
    if (result.open) open.push(result.open)
  }
  episodes.sort((a, b) => a.closedAt - b.closedAt || a.episodeId.localeCompare(b.episodeId))
  const targetIntents = facts.intents.filter(intent => intent.pipeline === pipeline)
  const unresolved = targetIntents.filter(intent => ['reserved', 'unknown'].includes(intent.state))
  const incomplete = targetIntents.filter(intent => intent.state === 'completed' && !matched.has(intent.ticketKey))
  const qualityIssues = [
    ...excluded,
    ...unresolved.map(intent => ({ reason: 'UNRESOLVED_INTENT', digest: intent.digest, openedAt: intent.createdAt, blocking: true })),
    ...incomplete.map(intent => ({ reason: 'COMPLETED_INTENT_WITHOUT_VERIFIED_FILL', digest: intent.digest, openedAt: intent.createdAt, blocking: true })),
  ]
  if (ledgerProblem) qualityIssues.push({ reason: ledgerProblem, blocking: true })
  const teamCycles = facts.cycles.filter(cycle => cycle.pipeline === pipeline)
  const groups = new Map()
  for (const episode of episodes) {
    const key = `${episode.digest}:${episode.currency}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(episode)
  }
  return {
    schema: 'team-learning/v1', pipeline, mode: 'local-paper', readOnly: true, episodes, open, excluded, qualityIssues,
    quality: {
      unresolved: unresolved.length, incompleteCompletedIntents: incomplete.length, eligibleEpisodes: episodes.length,
      excludedGroups: excluded.length, complete: !qualityIssues.length,
    },
    cycles: {
      done: teamCycles.filter(cycle => cycle.state === 'done').length,
      failed: teamCycles.filter(cycle => cycle.state === 'failed').length,
      noIntent: teamCycles.filter(cycle => cycle.state === 'done' && cycle.reason === 'no-intent').length,
    },
    cohorts: [...groups.values()].map(rows => ({
      digest: rows[0].digest, currency: rows[0].currency, ...(rows[0].strategy ? { strategy: rows[0].strategy } : {}),
      ...statistics(rows),
    })),
    limitations: [
      'strategy 是配置声明的资产版本；宿主实际加载内容仍需核验。',
      '按可核实的空仓边界分段，报告含有保护退出、排除段及数据质量问题。',
      '无真实结算、风险 R 倍数、MFE/MAE 或未交易反事实。',
    ],
  }
}

export function statistics(rows) {
  const n = rows.length
  return {
    n, wins: rows.filter(row => row.netPnl > 0).length, losses: rows.filter(row => row.netPnl < 0).length,
    meanNetReturn: n ? rows.reduce((sum, row) => sum + row.netReturn, 0) / n : null,
    netPnl: rows.reduce((sum, row) => sum + row.netPnl, 0), fees: rows.reduce((sum, row) => sum + row.fees, 0),
  }
}

function windowQuality(report, digest, trainEnd, holdoutStart, endAt) {
  if (!Array.isArray(report.qualityIssues)) return report.quality
  const issues = report.qualityIssues.filter(issue =>
    (!issue.digest || issue.digest === digest) &&
    ((!finite(issue.openedAt) || issue.openedAt < trainEnd) ||
      ((!finite(issue.openedAt) || issue.openedAt <= endAt) && (!finite(issue.closedAt) || issue.closedAt >= holdoutStart))))
  return { complete: !issues.some(issue => issue.blocking), issues }
}

// The split is descriptive. A strategy declaration and embargo do not provide a baseline.
export function evaluateCohort(report, {
  digest, cutoff, embargoHours = 24, minSamples = 30, trainBefore = null, endAt = null, strategy = null,
}) {
  if (!/^[a-f0-9]{64}$/.test(digest) || typeof cutoff !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(cutoff) ||
      !finite(Date.parse(cutoff)) || !finite(embargoHours) || embargoHours < 0 || embargoHours > 720 ||
      !Number.isSafeInteger(minSamples) || minSamples < 30) throw new Error('Invalid evaluation parameters')
  const t = Date.parse(cutoff)
  const trainEnd = trainBefore ?? t, holdoutStart = t + embargoHours * 3600000
  if ((trainBefore !== null && (!finite(trainBefore) || trainBefore > t)) ||
      (endAt !== null && (!finite(endAt) || endAt <= holdoutStart))) throw new Error('Invalid observation window')

  const rows = report.episodes.filter(episode => episode.digest === digest &&
    (endAt === null || episode.openedAt <= endAt) && (!strategy || sameStrategy(episode.strategy, strategy)))
  const train = rows.filter(episode => episode.closedAt < trainEnd)
  const holdout = rows.filter(episode => episode.openedAt >= holdoutStart && (endAt === null || episode.closedAt <= endAt))
  if (new Set(rows.map(episode => episode.currency)).size > 1) throw new Error('Mixed currencies')
  const quality = endAt === null ? report.quality : windowQuality(report, digest, trainEnd, holdoutStart, endAt)
  return {
    schema: 'team-evaluation/v1', pipeline: report.pipeline, digest, cutoff, embargoHours, minSamples,
    currency: rows[0]?.currency ?? null, train: statistics(train), holdout: statistics(holdout),
    excludedBoundary: rows.length - train.length - holdout.length, quality,
    status: !quality.complete ? 'data-quality-blocked' :
      train.length < minSamples || holdout.length < minSamples ? 'insufficient-samples' : 'exploratory-only',
    promotionAllowed: false, automatic: false, dataHash: stableDigest({ train, holdout }),
    ...(endAt === null ? {} : { samples: { train, holdout } }),
    note: '时间切分描述统计；未证实策略版本独立性、基线或交易策略因果效应。',
  }
}
