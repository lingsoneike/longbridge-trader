/**
 * The pre-trade gate for a new proposal.
 *
 * Coupling here used to be accidental: the proposal handler reached straight
 * into the live journal, the protection snapshot and wall-clock time. The
 * factory takes those collaborators as arguments instead, so the collected
 * decision can be tested without booting the plugin, and the handler keeps only
 * the side effects (audit, throw).
 */
import { preTradeCheck } from './pre-trade.js'

/** Message used when the quote snapshot is older than the budget. */
export function staleQuoteMessage(quoteAgeMs, maxQuoteAgeMs) {
  if (quoteAgeMs === null) return null
  return (
    `提案快照已经 ${Math.round(quoteAgeMs / 1000)} 秒，` +
    `超过 maxQuoteAgeMs=${Math.round(maxQuoteAgeMs / 1000)} 秒；重新取行情后再提案。`
  )
}

/**
 * @param {object} deps
 * @param {(args:object)=>string|null} deps.reconcileGateRefusal
 * @param {(symbol:string)=>Array} deps.entryProtections
 * @param {(locks:Array)=>string} deps.lockReason
 * @param {(refusal:string|null, fallback:string)=>{ok:boolean,code?:string,reason?:string}} deps.splitRefusal
 * @param {()=>number} [deps.now]
 * @param {number} deps.maxQuoteAgeMs
 */
export function createProposalGate({
  reconcileGateRefusal,
  entryProtections,
  lockReason,
  splitRefusal,
  now = Date.now,
  maxQuoteAgeMs,
}) {
  /**
   * @param {object} input
   * @param {{symbol:string,side:string,quantity:number}} input.fields
   * @param {boolean} input.riskReducing
   * @param {{ok:boolean,code?:string,message?:string}} input.directive
   * @param {{checked:boolean,unknown:number}} input.reconcileGate
   * @param {string} input.gateMode
   * @param {object|null} input.snapshot
   * @param {number} input.reconcileThreshold
   */
  return function evaluate({ fields, riskReducing, directive, reconcileGate, gateMode, snapshot, reconcileThreshold }) {
    // An unresolved submit means we do not know what the broker already has.
    // Opening more risk first is how a retry storm becomes a double position.
    let gateRefusal = null
    if (!riskReducing && (gateMode === 'live' || gateMode === 'broker-paper')) {
      gateRefusal = reconcileGateRefusal({
        checked: reconcileGate.checked,
        unknown: reconcileGate.unknown,
        threshold: reconcileThreshold,
        mode: gateMode,
      })
    }

    // Entry locks gate new risk only; a close must always get through.
    const locks = riskReducing ? [] : entryProtections(fields.symbol)
    const lockText = lockReason(locks)

    // A snapshot older than the budget must not price risk.
    const quoteAge =
      snapshot && Number.isFinite(Number(snapshot.at)) ? Math.max(0, now() - Number(snapshot.at)) : null
    const stale = staleQuoteMessage(quoteAge, maxQuoteAgeMs)

    const decision = preTradeCheck([
      { name: 'directive', ok: directive.ok, code: directive.code, reason: directive.message },
      { name: 'reconcile', ok: !gateRefusal, ...splitRefusal(gateRefusal, 'RECONCILE_PENDING') },
      { name: 'protection', ok: locks.length === 0, code: 'PROTECTION_ACTIVE', reason: lockText },
      {
        name: 'quote-freshness',
        ok: quoteAge === null || quoteAge <= maxQuoteAgeMs,
        code: 'QUOTE_STALE',
        reason: stale,
      },
    ])

    return { gateRefusal, locks, lockText, quoteAge, decision }
  }
}
