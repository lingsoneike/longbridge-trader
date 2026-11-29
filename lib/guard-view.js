/** The panel guard table keeps only the fields the UI renders; the action
 *  decision still happens in guardScanDetailed with the full rows. */
export function guardView(rows) {
  return (rows || []).map((row) => ({
    symbol: row.symbol,
    pool: row.pool,
    quantity: row.quantity,
    pnlPct: row.pnlPct,
    holdDays: row.holdDays,
    triggers: row.triggers,
  }))
}
