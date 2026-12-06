import { readFileSync } from 'node:fs'
import { redactText } from '../redact.js'

const roles = ['lead', 'researcher', 'trader', 'risk', 'inspector']
const bounded = (value, max) => typeof value === 'string' && value.length <= max
  ? redactText(value).trim() : ''

// A read-only display projection, independent of the run, scheduler and ticket stores.
export function loadCollaborationReports(file) {
  let rows = []
  try {
    const raw = readFileSync(file, 'utf8')
    if (Buffer.byteLength(raw) <= 65536) {
      const data = JSON.parse(raw.replace(/^\uFEFF/, ''))
      if (data?.version === 1 && Array.isArray(data.reports) && data.reports.length <= 20) rows = data.reports
    }
  } catch { /* Missing or malformed imports must not take down the workspace. */ }

  const reports = new Map()
  const seen = new Set()
  for (const row of rows) {
    if (row?.source !== 'manual-session-demo' || !/^DEMO-[A-Z0-9-]{1,48}$/.test(row.id || '') ||
        !/^PL\d{6}$/.test(row.pipeline || '') || !/^CR\d{6}$/.test(row.crew || '') ||
        !Number.isFinite(row.observedAt) || row.observedAt < 0 || row.observedAt > 8640000000000000 ||
        !Array.isArray(row.roles) || row.roles.length !== roles.length || seen.has(row.id)) continue
    const result = bounded(row.result, 260)
    const scope = bounded(row.scope, 140)
    const handoffs = roles.map((role, index) => {
      const entry = row.roles[index]
      if (entry?.role !== role) return null
      const sessionAgent = bounded(entry.sessionAgent, 80)
      const output = bounded(entry.output, 500)
      return /^[a-z0-9-]+$/.test(sessionAgent) && output ? { role, sessionAgent, output } : null
    })
    if (!result || !scope || handoffs.some(v => !v) || new Set(handoffs.map(v => v.sessionAgent)).size !== roles.length) continue
    seen.add(row.id)
    const key = `${row.pipeline}:${row.crew}`
    const list = reports.get(key) || []
    list.push({ id: row.id, source: 'manual-session-demo', observedAt: row.observedAt, scope, result, handoffs })
    reports.set(key, list)
  }
  for (const list of reports.values()) list.sort((a, b) => b.observedAt - a.observedAt)
  return { forTeam: (pipeline, crew) => reports.get(`${pipeline}:${crew}`) || [] }
}
