// Offline acceptance helper. The caller supplies a host-owned history method
// and an operator-registered target; neither input comes from model text.
// A confirmed delivery can wake a dry run, never authorize broker operations.
export function createHostReceiptGate(ctx, db, now = Date.now) {
  const schedule = ctx.get('schedule')
  if (typeof schedule?.history !== 'function') return null
  return createReceiptGate(db, schedule.history.bind(schedule), now)
}
export function createReceiptGate(db, history, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS isolated_consumed_delivery (
    message_id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    scheduled_at TEXT NOT NULL,
    UNIQUE (task_id, scheduled_at)
  )`)
  const insert = db.prepare(`INSERT INTO isolated_consumed_delivery VALUES (?, ?, ?)
    ON CONFLICT DO NOTHING`)
  return async function claim(registration, messageId) {
    const {taskId, sessionId, scheduledAt, maxLagMs} = registration ?? {}
    if (![taskId,sessionId,scheduledAt,messageId].every(value => typeof value === 'string' && value.length > 0 && value.length <= 160) ||
      !Number.isSafeInteger(maxLagMs) || maxLagMs < 1 || maxLagMs > 300000) return false
    const slot = Date.parse(scheduledAt)
    if (!Number.isFinite(slot) || new Date(slot).toISOString() !== scheduledAt) return false
    let page
    try { page = await history({id:taskId,limit:32}) }
    catch { return false } // unavailable delivery evidence must never wake the run
    if (page?.id !== taskId || page.code !== undefined || !Array.isArray(page.records) || page.records.length > 32 || page.records.some(row => !row || typeof row !== 'object')) return false
    const exact = page.records.filter(row => row.messageId === messageId && row.targetSessionId === sessionId && row.scheduledAt === scheduledAt)
    if (exact.length !== 1) return false
    const { deliveredAt } = exact[0]
    if (typeof deliveredAt !== 'string') return false
    const delivery = Date.parse(deliveredAt)
    if (!Number.isFinite(delivery) || new Date(delivery).toISOString() !== deliveredAt) return false
    const at = now()
    if (!(slot <= delivery && delivery <= at && at - slot <= maxLagMs)) return false
    // Claim before dispatch. A crash after claiming loses one dry run rather
    // than executing it twice; ambiguous claims are not retried.
    return insert.run(messageId,taskId,scheduledAt).changes === 1
  }
}
