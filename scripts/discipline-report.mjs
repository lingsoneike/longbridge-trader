#!/usr/bin/env node
// Daily discipline report for the trading plugin.
//
// Reads only files the plugin already writes (state.json / audit.jsonl /
// pipelines.json / crews.json / forecasts.json). No network, no broker calls.
//
// Usage:
//   node scripts/discipline-report.mjs            # today (local time)
//   node scripts/discipline-report.mjs --days 7   # last 7 days
//   node scripts/discipline-report.mjs --json     # print JSON instead of Markdown

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const dataDir = process.env.LONGBRIDGE_TRADER_DIR || path.join(os.homedir(), '.dsh', 'longbridge-trader')
const outDir = path.join(dataDir, 'discipline')

function arg(name, fallback) {
  const args = process.argv.slice(2)
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : fallback
}
const DAYS = Math.max(1, Number(arg('--days', 1)) || 1)
const AS_JSON = process.argv.includes('--json')

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function auditRows() {
  const file = path.join(dataDir, 'audit.jsonl')
  const out = []
  let raw = ''
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return out
  }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line))
    } catch {
      // A torn last line is expected after a crash; one bad row must not hide the rest.
    }
  }
  return out
}

const state = readJson(path.join(dataDir, 'state.json'), { tickets: [] })
const pipelines = readJson(path.join(dataDir, 'pipelines.json'), { items: [] })
const crews = readJson(path.join(dataDir, 'crews.json'), { items: [] })
const learning = readJson(path.join(dataDir, 'learning.json'), { samples: [] })
const pipelineById = new Map((pipelines.items || []).map((p) => [p.id, p]))
const crewByPipeline = new Map((crews.items || []).map((c) => [c.pipeline, c]))

const dayKey = (iso) => {
  const d = new Date(iso)
  // Local calendar day: the report is for the operator, not for UTC.
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const today = new Date()
const days = []
for (let i = DAYS - 1; i >= 0; i -= 1) {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
  days.push(dayKey(d.toISOString()))
}

const tickets = new Map()
for (const row of auditRows()) {
  if (!row.ticketId) continue
  const entry = tickets.get(row.ticketId) || { id: row.ticketId }
  if (row.event === 'ticket.proposed') {
    entry.day = dayKey(row.ts)
    entry.pipeline = row.pipeline ?? null
    entry.role = row.role ?? null
    entry.symbol = row.request?.symbol ?? null
    entry.side = row.request?.side ?? null
    entry.notional = Number(row.request?.notional) || 0
    entry.category = row.category ?? null
    entry.stopPrice = row.stopPrice ?? null
    entry.targetPrice = row.targetPrice ?? null
    // Rows written before the discipline instrumentation have no thesisChars.
    // Treat them as "not instrumented" instead of accusing them of a 0-char thesis.
    entry.instrumented = row.thesisChars != null
    entry.thesisChars = entry.instrumented ? Number(row.thesisChars) || 0 : null
    entry.evidence = Array.isArray(row.evidenceIds) ? row.evidenceIds.length : 0
    entry.confidence = Number(row.confidence) || null
  } else if (row.event === 'ticket.reviewed') {
    entry.reviewed = true
    entry.approved = row.approved === true
    entry.reviewCode = row.code ?? null
  } else if (row.event === 'ticket.executed') {
    entry.executed = true
    entry.orderId = row.orderId ?? null
    entry.filled = row.filled ?? null
  } else if (row.event === 'ticket.rejected') {
    entry.rejected = true
    entry.rejectCode = row.code ?? null
  }
  tickets.set(row.ticketId, entry)
}

const daily = new Map()
for (const day of days) {
  daily.set(day, {
    day,
    proposed: 0, approved: 0, executed: 0, rejected: 0,
    byPipeline: new Map(), rejectCodes: new Map(),
    violations: [],
  })
}

for (const ticket of tickets.values()) {
  const bucket = daily.get(ticket.day)
  if (!bucket) continue
  const executed = ticket.executed === true
  const reviewed = ticket.reviewed === true
  bucket.proposed += 1
  if (reviewed && ticket.approved) bucket.approved += 1
  if (executed) bucket.executed += 1
  if (reviewed && !ticket.approved) {
    bucket.rejected += 1
    const code = ticket.reviewCode || 'UNKNOWN'
    bucket.rejectCodes.set(code, (bucket.rejectCodes.get(code) || 0) + 1)
  }
  const pipelineId = ticket.pipeline || 'unassigned'
  const row = bucket.byPipeline.get(pipelineId) || {
    pipelineId, proposed: 0, approved: 0, executed: 0, notional: 0,
    stop: 0, target: 0, thesis: 0, evidence: 0, confidence: [],
    oversize: 0, symbols: new Map(), instrumented: 0,
  }
  bucket.byPipeline.set(pipelineId, row)
  row.proposed += 1
  if (reviewed && ticket.approved) row.approved += 1
  if (!executed) continue
  row.executed += 1
  row.notional += ticket.notional
  if (ticket.instrumented) row.instrumented += 1
  row.symbols.set(ticket.symbol || '?', (row.symbols.get(ticket.symbol || '?') || 0) + ticket.notional)
  if (ticket.instrumented || ticket.stopPrice != null) {
    if (ticket.stopPrice != null) row.stop += 1
    if (ticket.targetPrice != null) row.target += 1
    if (ticket.thesisChars >= 40) row.thesis += 1
    if (ticket.evidence >= 1) row.evidence += 1
  }
  if (ticket.confidence != null) row.confidence.push(ticket.confidence)
  const cap = Number(pipelineById.get(pipelineId)?.caps?.maxNotional) || 0
  if (cap > 0 && ticket.notional > cap) {
    row.oversize += 1
    bucket.violations.push(`${ticket.id} ${ticket.symbol} 名义 ${ticket.notional} 超过管线 ${pipelineId} 单笔 ${cap}`)
  }
  if (ticket.instrumented) {
    if (ticket.stopPrice == null) bucket.violations.push(`${ticket.id} ${ticket.symbol} 执行时没有止损价`)
    if (ticket.thesisChars < 20) bucket.violations.push(`${ticket.id} ${ticket.symbol} 理由过短（${ticket.thesisChars} 字）`)
  }
}

function scoreRow(row) {
  if (!row.executed || !row.instrumented) return null
  const n = row.instrumented
  const parts = [
    [row.stop / n, 0.3],
    [row.target / n, 0.15],
    [row.thesis / n, 0.15],
    [row.evidence / n, 0.15],
    [1 - row.oversize / n, 0.25],
  ]
  return Math.round(parts.reduce((sum, [v, w]) => sum + v * w, 0) * 100)
}

const render = (bucket) => {
  const lines = []
  lines.push(`# 交易纪律日报 · ${bucket.day}`)
  lines.push('')
  lines.push(`- 提案 ${bucket.proposed}，审核通过 ${bucket.approved}，执行 ${bucket.executed}，驳回 ${bucket.rejected}`)
  const scoreRows = [...bucket.byPipeline.values()].filter((r) => r.executed > 0)
  lines.push(`- 管线覆盖 ${bucket.byPipeline.size} 条；有成交 ${scoreRows.length} 条`)
  if (bucket.rejectCodes.size) {
    lines.push(`- 驳回原因：${[...bucket.rejectCodes.entries()].map(([c, n]) => `${c}×${n}`).join('，')}`)
  } else {
    lines.push('- 驳回原因：无')
  }
  lines.push('')
  if (!bucket.byPipeline.size) {
    lines.push('今天没有提案记录。埋点已就绪，等下一次 `lb_propose`。')
    return lines.join('\n')
  }
  lines.push('| 管线 | 提案 | 通过 | 执行 | 名义 HKD | 止损设置率 | 目标价率 | 理由≥40字 | 证据率 | 纪律分 |')
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const row of [...bucket.byPipeline.values()].sort((a, b) => b.executed - a.executed || a.pipelineId.localeCompare(b.pipelineId))) {
    const n = row.instrumented || 1
    const pct = (v) => (row.instrumented ? `${Math.round((v / n) * 100)}%` : '未埋点')
    lines.push(
      `| ${row.pipelineId} | ${row.proposed} | ${row.approved} | ${row.executed} | ${row.notional.toFixed(0)} | ` +
      `${pct(row.stop)} | ${pct(row.target)} | ${pct(row.thesis)} | ${pct(row.evidence)} | ${scoreRow(row) ?? '—'} |`,
    )
  }
  lines.push('')
  if (bucket.violations.length) {
    lines.push('## 违规项')
    for (const v of bucket.violations.slice(0, 30)) lines.push(`- ${v}`)
  } else {
    lines.push('## 违规项')
    lines.push('- 无')
  }
  lines.push('')
  lines.push('> 纪律分 = 止损设置 30% + 目标价 15% + 理由≥40字 15% + 至少一条证据 15% + 未超单笔上限 25%。')
  return lines.join('\n')
}

fs.mkdirSync(outDir, { recursive: true })
const summary = []
for (const day of days) {
  const bucket = daily.get(day)
  const doc = render(bucket)
  const file = path.join(outDir, `${day}.md`)
  fs.writeFileSync(file, doc, 'utf8')
  const json = {
    day,
    proposed: bucket.proposed,
    approved: bucket.approved,
    executed: bucket.executed,
    rejected: bucket.rejected,
    pipelines: [...bucket.byPipeline.values()].map((row) => ({
      pipelineId: row.pipelineId,
      crewId: crewByPipeline.get(row.pipelineId)?.id ?? null,
      proposed: row.proposed,
      approved: row.approved,
      executed: row.executed,
      notional: row.notional,
      instrumented: row.instrumented,
      stopRate: row.instrumented ? row.stop / row.instrumented : null,
      targetRate: row.instrumented ? row.target / row.instrumented : null,
      evidenceRate: row.instrumented ? row.evidence / row.instrumented : null,
      disciplineScore: scoreRow(row),
      symbols: [...row.symbols.entries()],
    })),
    violations: bucket.violations,
  }
  fs.writeFileSync(path.join(outDir, `${day}.json`), JSON.stringify(json, null, 2), 'utf8')
  summary.push(json)
}

const teams = (crews.items || []).map((c) => ({
  pipeline: c.pipeline,
  theme: pipelineById.get(c.pipeline)?.theme ?? null,
  crew: c.id,
  name: c.name,
  enabled: c.enabled !== false,
}))
fs.writeFileSync(path.join(outDir, 'teams.json'), JSON.stringify(teams, null, 2), 'utf8')

if (AS_JSON) {
  console.log(JSON.stringify({ days: summary, teams, learningSamples: learning.samples?.length ?? 0 }, null, 2))
} else {
  const last = summary[summary.length - 1]
  const doc = fs.readFileSync(path.join(outDir, `${last.day}.md`), 'utf8')
  if (days.length > 1) {
    console.log('| 日期 | 提案 | 通过 | 执行 | 驳回 | 有成交管线 | 违规 |')
    console.log('| --- | ---: | ---: | ---: | ---: | ---: | ---: |')
    for (const day of summary) {
      const active = day.pipelines.filter((p) => p.executed > 0).length
      console.log(`| ${day.day} | ${day.proposed} | ${day.approved} | ${day.executed} | ${day.rejected} | ${active} | ${day.violations.length} |`)
    }
    console.log('')
  }
  console.log(doc)
  console.log(`\n已写入 ${outDir}（${days.length} 天，teams.json 含全部团队）`)
}
