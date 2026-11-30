/**
 * Create the proposal ticket and write its audit row in one place.
 *
 * The approval fingerprint is reserved before the response returns: two
 * proposals of the identical order used to both pass validation and both fill.
 */

export function createProposalTicket(deps = {}) {
  const required = ['createTicket', 'rememberOrder', 'audit', 'auditFile', 'settings', 'role', 'pipeline', 'order', 'thesis', 'confidence', 'mode']
  for (const name of required) {
    if (deps[name] === undefined) throw new TypeError(`createProposalTicket 需要 ${name}。`)
  }
  const {
    createTicket,
    rememberOrder,
    audit,
    auditFile,
    settings,
    role,
    pipeline,
    order,
    thesis,
    snapshot = null,
    confidence,
    evidenceIds = [],
    book = null,
    evidenceSnapshot = null,
    mode,
    sizing = null,
    plan = null,
    crewCheck = null,
  } = deps

  const ticket = createTicket({
    role,
    pipeline: pipeline.id,
    fields: order,
    thesis,
    snapshot,
    confidence,
    evidenceIds: Array.isArray(evidenceIds) ? evidenceIds : [],
    book,
    evidenceSnapshot,
    // The mode is signed into the ticket: an approval made in paper must not
    // turn into a live order when the plugin is switched over.
    mode,
    ttlMs: settings.proposalTtlMs,
  })
  // Reserve the duplicate-order fingerprint now, not after placement: two
  // proposals of the same order used to both pass validate and both fill.
  rememberOrder({ fingerprint: order.fingerprint, ticketId: ticket.id })
  audit(auditFile, {
    event: 'ticket.proposed',
    ticketId: ticket.id,
    pipeline: pipeline.id,
    role,
    // Discipline telemetry: these fields are what the daily report scores,
    // so they must be captured even when the ticket later expires.
    thesisChars: String(thesis || '').length,
    stopPrice: Number.isFinite(Number(order.stopPrice)) ? Number(order.stopPrice) : null,
    targetPrice: Number.isFinite(Number(order.targetPrice)) ? Number(order.targetPrice) : null,
    request: order,
    snapshot,
    confidence: confidence.effective,
    evidenceIds: ticket.evidence.evidenceIds,
    sizing: sizing?.ok
      ? {
          p: sizing.p,
          rewardRisk: sizing.b,
          edge: sizing.edge,
          kelly: sizing.raw,
          recommendedFraction: sizing.recommendedFraction,
          suggestedNotional: sizing.suggestedNotional,
          orderNotional: sizing.orderNotional,
          verdict: sizing.verdict,
          source: plan?.source,
        }
      : null,
    pipeline: pipeline.id,
    crew: crewCheck?.crew ? crewCheck.crew.id : null,
    book: book || 'live-or-paper',
  })
  return { ticket }
}
