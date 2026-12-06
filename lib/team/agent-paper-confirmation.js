import { createAgentPaperRequests } from './agent-paper-requests.js'
import { createAgentPaperApprovals } from './agent-paper-approval.js'

// Composition root must authenticate the operator and independently resolve
// the scope from the current signed ticket/account before accepting a decision.
export function createAgentPaperConfirmation({ bindings, now = Date.now }) {
  const inbox = createAgentPaperRequests({ now })
  const approvals = createAgentPaperApprovals({ now })
  const checks = new Map()
  const same = (a, b) => b && ['actor', 'account', 'epoch', 'pipelineId', 'ticketId', 'digest', 'venue', 'paperOnly', 'operation'].every(k => a[k] === b[k])
  const binding = scope => bindings.check(scope.actor, { ...scope, permission: 'trade' })
  function prune() {
    for (const [id, row] of checks) if (row.expiresAt <= now() || !row.current()) checks.delete(id)
  }
  return {
    request(scope, terms, expiresAt) {
      prune()
      const current = binding(scope)
      if (!current) return null
      const row = inbox.add({ ...terms, scope, operation: scope.operation, expiresAt })
      if (row) checks.set(row.id, { current, expiresAt: row.expiresAt })
      return row
    },
    list() { prune(); return inbox.list().filter(row => checks.has(row.id)) },
    decide(id, resolvedScope, accept) {
      prune()
      const check = checks.get(id)
      checks.delete(id)
      const row = inbox.take(id)
      if (!check?.current() || !row || accept !== true) return false
      const scope = typeof resolvedScope === 'function' ? resolvedScope({ ...row.scope, operation: row.operation }) : resolvedScope
      if (!same({ ...row.scope, operation: row.operation }, scope)) return false
      return approvals.approve({ ...scope, bindingCurrent: check.current }, row.expiresAt)
    },
    reserve(scope) {
      return binding(scope) ? approvals.reserve(scope) : null
    },
    clear() { checks.clear(); inbox.clear(); approvals.clear() },
  }
}
