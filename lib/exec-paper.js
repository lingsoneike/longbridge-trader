/**
 * The simulated fill path of `lb_execute_ticket` (paper mode and shadow
 * tickets). A placement that never reaches the ledger must not leave the ticket
 * burned, or the same idea cannot be retried after fixing the cause; the ticket
 * is released and the burn journal entry is removed before the error is thrown.
 */

export function createExecPaper(deps = {}) {
  for (const name of ['placePaper', 'releaseTicket', 'persistState', 'burnJournal', 'audit', 'auditFile', 'rememberOrder', 'describeOrder']) {
    if (deps[name] === undefined) throw new TypeError(`createExecPaper 需要 ${name}。`)
  }
  const { placePaper, releaseTicket, persistState, burnJournal, audit, auditFile, rememberOrder, describeOrder } = deps

  return async function runPaperExecution({ order, quote, pending, meta, ticketId, mode, shadow }) {
    const result = await placePaper(order, quote, pending.role, meta)
    if (!result.ok) {
      const released = releaseTicket(ticketId, { reason: `${result.code}: ${result.message}`.slice(0, 160) })
      if (released.ok && persistState()) {
        burnJournal.unburn(ticketId)
        audit(auditFile, { event: 'ticket.released', ticketId, reason: String(result.code) })
      }
      throw new Error(`[${result.code}] ${result.message}`)
    }
    rememberOrder({ ...order, ticketId })
    audit(auditFile, {
      event: 'ticket.executed',
      ticketId,
      mode,
      book: meta.book,
      request: order,
      orderId: result.order?.id,
    })
    return (
      `[${shadow ? 'shadow' : 'paper'}] 已按票据 ${ticketId} 执行：${describeOrder(order)}\n${result.message}` +
      (result.warning ? `\n⚠️ ${result.warning}` : '') +
      (shadow
        ? '\n（实盘模式下的影子单：只进模拟账本，未提交任何真实订单；结果会回灌置信度模型。）'
        : '\n（模拟盘，未产生真实交易。）')
    )
  }
}
