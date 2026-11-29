/**
 * Burn an approved ticket immediately before submission, and build the
 * attribution record that goes with the order.
 *
 * The journal is written before state.json: if the JSON write fails, the
 * journal still prevents a restart from re-arming the ticket and executing it
 * twice. A failed persist therefore refuses the execution outright.
 */

export function createExecBurn(deps = {}) {
  for (const name of ['consumeTicket', 'burnJournal', 'persistState', 'tierOf']) {
    if (!deps[name]) throw new TypeError(`createExecBurn 需要 ${name}。`)
  }
  const { consumeTicket, burnJournal, persistState, tierOf } = deps

  function burnTicket(ticketId) {
    const consumed = consumeTicket(ticketId)
    if (!consumed.ok) throw new Error(`[${consumed.code}] ${consumed.message}`)
    // Journal the burn before touching state.json: if the JSON write below fails,
    // the journal still prevents a restart from re-arming the ticket.
    burnJournal.burn(ticketId)
    if (persistState() === false) {
      throw new Error(
        '[PERSIST_FAILED] 票据已作废，但 state.json 写盘失败：为了不出现「重启后票据复活再执行一次」，本次不执行。请先修好 stateFile 的写权限再重试。',
      )
    }
    return consumed.ticket.fields
  }

  function executionMeta({ ticketId, pending, shadow, brokerVenue }) {
    return {
      ticketId,
      role: pending.role,
      pipeline: pending.pipeline ?? null,
      evidenceIds: pending.evidence?.evidenceIds || [],
      evidenceTier: tierOf(pending.evidence?.evidenceIds),
      reason: pending.thesis ? String(pending.thesis).slice(0, 160) : null,
      book: shadow ? 'shadow' : brokerVenue ? 'broker-paper' : 'paper',
      venue: brokerVenue ? 'broker-paper' : 'live',
      claimedConfidence: pending.evidence?.effective ?? pending.evidence?.claimed ?? null,
      evidenceSnapshot: pending.evidence?.snapshot || [],
    }
  }

  return { burnTicket, executionMeta }
}
