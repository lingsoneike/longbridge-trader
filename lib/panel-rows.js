// Panel rows for tickets and crews. Pure projections: the caller owns ticket
// storage, pipeline storage and ledger lookups, so these stay unit-testable.

import { pipelineById } from './pipelines.js'

/**
 * One ticket as the panel shows it. The live confirmation code is only attached
 * to an approved, non-paper ticket in live mode — a person reads it off the
 * panel and says it, so the model must not be able to mint it while proposing.
 */
export function ticketRow(ticket, { mode, confirmCodeFor = () => null } = {}) {
  return {
    id: ticket.id,
    role: ticket.role,
    symbol: ticket.fields?.symbol,
    side: ticket.fields?.side,
    quantity: ticket.fields?.quantity,
    status: ticket.status,
    expiresAt: ticket.expiresAt,
    book: ticket.book || null,
    shadow: ticket.book === 'paper',
    confidence: ticket.evidence?.effective ?? null,
    confirmCode: mode === 'live' && !ticket.book && ticket.status === 'approved' ? confirmCodeFor(ticket.id) : null,
  }
}

export function ticketsView(tickets, options) {
  return (tickets || []).map((ticket) => ticketRow(ticket, options))
}

/** One crew row; `pipelineMissing` tells the panel a pointed-at line is gone. */
export function crewRow(crew, { pipeline, stats = null }) {
  return {
    id: crew.id,
    name: crew.name,
    pipeline: crew.pipeline,
    pipelineName: pipeline ? pipeline.name : null,
    pipelineMissing: !pipeline,
    roles: Array.isArray(crew.roles) ? crew.roles : [],
    enabled: crew.enabled !== false,
    createdAt: crew.createdAt || null,
    updatedAt: crew.updatedAt || null,
    stats,
  }
}

export function crewsView(items, { pipelines, pipelineStats = () => null } = {}) {
  return (items || []).map((crew) =>
    crewRow(crew, {
      pipeline: pipelineById(pipelines, crew.pipeline),
      stats: pipelineStats(crew.pipeline),
    }),
  )
}
