import { createHash } from 'node:crypto'

// A review is evidence for the executor, never an execution grant. Only host
// code supplies live roles and the run scope. Model output supplies a verdict.
export function createTeamPaperReview(resolveRole) {
  const reviews = new WeakMap()
  const validRole = (actor, role, scope) => {
    const live = actor && resolveRole(actor)
    return live?.role === role && live.active === true && live.scope === scope
  }
  const digest = (scope, proposal) => {
    if (!Object.isFrozen(scope) || scope?.venue !== 'broker-paper' || scope.paperOnly !== true ||
        ![scope.runId,scope.pipeline,proposal?.symbol].every(x => typeof x === 'string' && x.length > 0) ||
        !['buy','sell'].includes(proposal.side) || proposal.orderType !== 'LO' ||
        ![proposal.quantity,proposal.priceMills].every(x => Number.isSafeInteger(x) && x > 0)) return null
    return createHash('sha256').update(JSON.stringify([scope.runId,scope.pipeline,proposal.symbol,proposal.side,proposal.orderType,proposal.quantity,proposal.priceMills])).digest('hex')
  }
  return {
    record({scope,trader,reviewer,proposal,verdict}) {
      if (trader === reviewer || verdict !== 'approve' || !validRole(trader,'trader',scope) || !validRole(reviewer,'reviewer',scope)) return null
      const key = digest(scope,proposal)
      if (!key) return null
      const handle = Object.freeze({})
      reviews.set(handle,{scope,trader,reviewer,key})
      return handle
    },
    consume(handle,scope,proposal) {
      const row = handle && reviews.get(handle)
      const current = () => Boolean(row && row.scope === scope && validRole(row.trader,'trader',scope) && validRole(row.reviewer,'reviewer',scope) && row.key === digest(scope,proposal))
      if (!current()) return false
      reviews.delete(handle)
      return current
    },
  }
}
