// Ticket lifecycle as an explicit table.
//
// Before this module every status change was an assignment scattered across
// tickets.js, which made "can an approved ticket go back to proposed?" a
// question nobody could answer by reading one file. The table below is the
// answer, and `transitionTicket` is the only runtime writer.
export const TICKET_STATES = ['proposed', 'approved', 'used', 'unconfirmed', 'expired', 'revoked', 'tampered']

// Terminal states cannot leave; `used` may become `unconfirmed` when a submit
// timed out, and `unconfirmed` may become `used` once the broker report arrives.
export const TICKET_TRANSITIONS = {
  proposed: ['approved', 'expired', 'revoked', 'tampered'],
  approved: ['used', 'unconfirmed', 'expired', 'revoked', 'tampered'],
  used: ['unconfirmed', 'approved'], // approved only via releaseTicket (broker rejection)
  unconfirmed: ['used', 'revoked'],
  expired: [],
  revoked: [],
  tampered: [],
}

export const ALLOWED_ACTIONS = {
  proposed: ['lb_review', 'lb_cancel_order'],
  approved: ['lb_execute_ticket', 'lb_review'],
  used: [],
  unconfirmed: ['lb_orders', 'lb_status'],
  expired: ['lb_propose'],
  revoked: ['lb_propose'],
  tampered: ['lb_propose'],
}

export function canTransition(from, to) {
  return Boolean(TICKET_TRANSITIONS[from]?.includes(to))
}

/**
 * Apply a transition in place. Returns a refusal instead of throwing so callers
 * can keep returning `{ok:false, code}` like the rest of the ticket API.
 */
export function transitionTicket(ticket, to, { now = Date.now(), reason = '' } = {}) {
  if (!ticket) return { ok: false, code: 'NOT_FOUND', message: '票据不存在。' }
  const from = ticket.status
  if (from === to) return { ok: true, ticket, from, to }
  if (!TICKET_TRANSITIONS[from]) {
    return { ok: false, code: 'TICKET_STATE', message: `票据状态「${from}」不在状态表里。` }
  }
  if (!canTransition(from, to)) {
    return {
      ok: false,
      code: 'TICKET_STATE',
      message: `提案 ${ticket.id} 不能从 ${from} 变成 ${to}（合法下一步：${TICKET_TRANSITIONS[from].join('、') || '无，已终止'}）。`,
    }
  }
  ticket.status = to
  if (to === 'used') ticket.usedAt = now
  if (to === 'unconfirmed') ticket.unconfirmedAt = now
  if (to === 'revoked') ticket.revokedAt = now
  if (reason) ticket.stateReason = String(reason).slice(0, 200)
  return { ok: true, ticket, from, to }
}

/** The state token shown in every ticket-related tool response. */
export function ticketStateToken(ticket) {
  if (!ticket) return { state: null, allowedNextActions: [] }
  return { state: ticket.status, allowedNextActions: ALLOWED_ACTIONS[ticket.status] || [] }
}

export function allowedNextActions(status) {
  return ALLOWED_ACTIONS[status] ? ALLOWED_ACTIONS[status].slice() : []
}
