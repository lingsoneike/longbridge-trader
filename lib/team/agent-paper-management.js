import { randomUUID } from 'node:crypto'

// Drafts never execute a management action. Only the authenticated panel may
// consume one, after revalidating the bound actor and current configuration.
export function createAgentPaperManagement({ now = Date.now, isCurrent } = {}) {
  const rows = new Map()
  const view = row => ({ id: row.id, pipelineId: row.pipelineId, agentId: row.actor.id, action: row.action, expiresAt: row.expiresAt })
  const alive = row => row.expiresAt > now() && typeof row.current === 'function' && row.current() === true && isCurrent?.(row) === true
  function sweep() {
    for (const [id, row] of rows) if (!alive(row)) rows.delete(id)
  }
  return {
    clear() { rows.clear() },
    request({ actor, pipelineId, account, epoch, action, current } = {}) {
      sweep()
      if (typeof current !== 'function' || rows.size >= 32 || !actor || typeof actor.id !== 'string' || !/^PL[0-9]{6,}$/.test(pipelineId || '') ||
          typeof account !== 'string' || !account || !Number.isSafeInteger(epoch) || !['pause-pipeline', 'close-team'].includes(action)) return null
      const row = Object.freeze({ id: randomUUID(), actor, pipelineId, account, epoch, action, current, expiresAt: now() + 120_000 })
      if (!alive(row)) return null
      rows.set(row.id, row)
      return view(row)
    },
    list(pipelineId) {
      sweep()
      return [...rows.values()].filter(row => row.pipelineId === pipelineId).map(view)
    },
    take({ id, pipelineId, account, epoch, action } = {}) {
      sweep()
      const row = rows.get(id)
      if (!row || row.pipelineId !== pipelineId || row.account !== account || row.epoch !== epoch || row.action !== action) return null
      rows.delete(id)
      return row
    },
  }
}
