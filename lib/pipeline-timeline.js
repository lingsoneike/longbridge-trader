// One pipeline's history, newest first: pipeline edits (with before/after) plus
// team events from the audit log. Pure view over rows the caller already has, so
// it can be unit-tested without a state file or a clock.

import { describeChange } from './pipelines.js'

const ACTION_LABEL = { create: '建线', update: '调整', enable: '启用', disable: '停用', remove: '删除' }
const CREW_LABEL = { opened: '开团队', rotated: '轮换凭证', closed: '关团队', removed: '删团队' }

/** Rows are sorted by timestamp descending and cut to `limit`. Missing times sort last. */
export function pipelineTimeline({ decisions = [], auditRows = [], limit = 20 } = {}) {
  const rows = []
  for (const decision of decisions) {
    rows.push({
      at: decision.at || null,
      kind: 'pipeline',
      action: decision.action || 'update',
      label: ACTION_LABEL[decision.action] || decision.action || '变更',
      changes: describeChange(decision.before, decision.after),
      note: decision.note || '',
      by: '人（面板/工具）',
    })
  }
  for (const row of auditRows) {
    if (!row || !String(row.event || '').startsWith('crew.')) continue
    const action = String(row.event).replace('crew.', '')
    rows.push({
      at: row.ts || null,
      kind: 'crew',
      action,
      label: CREW_LABEL[action] || action,
      changes: [],
      note: row.crewId ? `团队 ${row.crewId}` : '',
      by: row.via === 'panel' ? '人（面板）' : '人（工具）',
    })
  }
  return rows.sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, limit)
}
