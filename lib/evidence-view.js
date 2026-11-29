// Evidence selection: which registered items a ticket cites, and how strong the
// best one is. Kept free of the ledger so calling it in tests needs no state file.
//
// Unknown ids used to be silently dropped, which meant "I cite E999999" produced
// the same confidence cap as citing nothing. They are reported instead.

/**
 * @param {{items?:Array}} evidenceState
 * @param {string[]} evidenceIds explicit ids from the proposal (may be empty)
 * @param {(state:object, ids:string[])=>{items:Array, unknown:string[]}} resolveIds
 * @returns {{items:Array, explicit:boolean, unknown:string[]}}
 */
export function selectEvidence(evidenceState, evidenceIds, resolveIds) {
  if (!Array.isArray(evidenceIds) || !evidenceIds.length) {
    return { items: evidenceState?.items || [], explicit: false, unknown: [] }
  }
  const { items, unknown } = resolveIds(evidenceState, evidenceIds)
  return { items, explicit: true, unknown: unknown || [] }
}

/**
 * Strongest source tier among the cited ids, used for PnL attribution.
 *
 * @param {string[]} evidenceIds
 * @param {object} deps
 * @param {{items?:Array}} deps.evidenceState
 * @param {Function} deps.resolveIds
 * @param {(item:object)=>object} deps.scoreEvidence
 * @param {object} deps.model
 * @returns {string} tier, or 'none' when nothing is cited
 */
export function strongestTier(evidenceIds, { evidenceState, resolveIds, scoreEvidence, model }) {
  const { items } = selectEvidence(evidenceState, evidenceIds, resolveIds)
  let best = null
  for (const item of items) {
    const scored = scoreEvidence({ ...item, model })
    if (!best || scored.score > best.score) best = scored
  }
  return best ? best.tier : 'none'
}

/**
 * Table rows for `lb_evidence action=list`. Scoring is injected so this stays a
 * pure projection; the title is clipped because the column is for scanning, not
 * for reading the article.
 *
 * @param {Array} items
 * @param {{now?:number, scoreEvidence:Function, titleLimit?:number}} deps
 * @returns {Array<Array<string|number>>}
 */
export function evidenceTableRows(items, { now = Date.now(), scoreEvidence, titleLimit = 40 } = {}) {
  return (items || []).map((item) => {
    const scored = scoreEvidence({ url: item.url, kind: item.kind, publishedAt: item.publishedAt, now })
    const hours = Math.max(0, (now - Number(item.publishedAt || now)) / 3_600_000)
    const age = hours < 24 ? `${hours.toFixed(1)}h` : `${(hours / 24).toFixed(1)}d`
    return [
      item.id,
      scored.tierLabel,
      scored.score.toFixed(2),
      item.symbol || '全市场',
      item.direction || 'neutral',
      age,
      item.pipelineId || '全账户',
      String(item.title || '').slice(0, titleLimit),
    ]
  })
}

/** The "库内分布" line: biggest bucket first, global relabelled for humans. */
export function evidenceCountLine(counts, { labelFor = (id) => (id === 'global' ? '全账户' : id) } = {}) {
  return Object.entries(counts || {})
    .sort((a, b) => b[1] - a[1])
    .map(([id, count]) => `${labelFor(id)} ${count}`)
    .join('／')
}
