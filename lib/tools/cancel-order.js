// Cancelling is the one tool path that can reach a human's real broker order, so
// its ordering is the contract: input → paper-only mode gate → crew token →
// CANCEL_ANY human gate → ownership checks → audit-before-broker. Keep the three
// mode branches and their messages verbatim.
import { cancelledOrderTruth, unfilledShare } from '../order-truth.js'
import { journalScope, paperJournalRef } from '../paper-journal-scope.js'

export const CANCEL_ORDER_DESCRIPTION =
  '撤单。插件模拟盘撤销本地挂单；长桥模拟盘调用模拟账户撤单；live 模式调用长桥实盘撤单接口，会真实撤销券商订单。撤单是降低风险的操作，不需要 confirm。'

export const CANCEL_ORDER_PARAMETERS = {
  orderId: { type: 'string', required: true, description: '订单号（模拟盘形如 P000001）。' },
  crew: { type: 'string', description: '团队凭证：撤自己管线的单；撤别人管线的单会被 CREW_SCOPE 拒绝。' },
  confirm: {
    type: 'string',
    description: '实盘撤非本插件提交的订单属于券商端人工单，只能由人在面板确认；工具路径不接受 CANCEL_ANY。',
  },
}

export function createCancelOrder({
  paperOnly,
  modeOf,
  paperOnlyRefusal,
  crewByExactToken,
  confirmPhraseMatches,
  humanOnly,
  crews,
  persisted,
  liveIntentFor,
  isOurLiveOrder,
  brokerPaperAccount,
  contexts,
  requireCredentials,
  withTimeout,
  quoteTimeoutMs,
  audit,
  auditFile,
  auditStrict,
  explainError,
  paper,
  cancelShape,
  releaseUnfilledNotional,
  unbumpDaily,
  unbumpPipelineDaily,
  persistState,
}) {
  function releaseCancelQuota(row, truth) {
    const released = unfilledShare(row, truth)
    if (!(released > 0)) return 0
    if (typeof unbumpDaily === 'function') unbumpDaily(released, row?.currency)
    if (row?.pipeline && typeof unbumpPipelineDaily === 'function') unbumpPipelineDaily(row.pipeline, released, row?.currency)
    return released
  }

  return async function execute(args) {
    const orderId = String(args.orderId || '').trim()
    if (!orderId) throw new Error('orderId 不能为空。')
    const mode = modeOf()
    const paperOnlyBlocked = paperOnlyRefusal({ paperOnly, mode, action: 'cancel' })
    if (paperOnlyBlocked) throw new Error(paperOnlyBlocked)
    const token = String(args.crew || '').trim()
    const tokenCrew = token ? crewByExactToken(token) : null
    if (token && !tokenCrew) {
      throw new Error('[CREW_REQUIRED] 团队凭证无效（可能已轮换或团队已关闭）。')
    }
    if (tokenCrew && tokenCrew.enabled === false) {
      throw new Error('[CREW_CLOSED] 这个团队已经关闭，旧凭证不能撤单；请人在面板里重新开团队。')
    }
    // CANCEL_ANY touches a human's broker-side order; the model cannot mint
    // that confirmation phrase for itself.
    if (confirmPhraseMatches(args, 'CANCEL_ANY', { ci: true })) humanOnly()
    const assertCancelScope = (ownerPipeline) => {
      if (!ownerPipeline) return
      if (tokenCrew && tokenCrew.pipeline !== ownerPipeline) {
        throw new Error(`[CREW_SCOPE] 这个订单属于管线 ${ownerPipeline}，不是你的管线；不能替别人撤保护单。`)
      }
      const activeCrew = (crews.items || []).find((c) => c.pipeline === ownerPipeline && c.enabled)
      if (activeCrew && !tokenCrew) {
        throw new Error(`[CREW_REQUIRED] 管线 ${ownerPipeline} 有开着的团队，撤它的单要带 crew 凭证。`)
      }
    }

    if (mode === 'broker-paper') {
      const { creds } = await brokerPaperAccount()
      const owned = journalScope(persisted.liveOrders, mode, paperJournalRef(creds)).rows.filter(row => row.orderId === orderId)
      const brokerRow = owned.length === 1 && modeOf() === mode ? owned[0] : null
      assertCancelScope(brokerRow?.pipeline)
      if (!brokerRow || brokerRow.venue !== 'broker-paper' || String(brokerRow.orderId || '') !== orderId) {
        throw new Error(
          `[ORDER_NOT_OURS] 订单 ${orderId} 不在本插件的长桥模拟盘订单记录里；模拟盘只允许撤自己提交的单。`,
        )
      }
      const { trade } = contexts(creds)
      auditStrict(auditFile, {
        event: 'cancel.broker-paper',
        mode,
        orderId,
        phase: 'request',
      })
      try {
        await withTimeout(trade.cancelOrder(orderId), quoteTimeoutMs, '模拟盘撤单')
        // A cancel can arrive after a partial fill; only the broker's own row
        // tells us how much traded, and only the untraded share may be released.
        const truth = await cancelledOrderTruth(trade, orderId, { withTimeout, timeoutMs: quoteTimeoutMs })
        const released = releaseCancelQuota(brokerRow, truth)
        const shape = truth
          ? { canceled: true, filled: truth.filled, remaining: truth.filled === null ? null : truth.quantity - truth.filled }
          : { canceled: true, filled: null, remaining: null, confirmed: false }
        return (
          `已向长桥模拟账户提交撤单请求：${orderId}。` +
          (truth
            ? `已核对券商回报：成交 ${shape.filled ?? '未知'}，剩余 ${shape.remaining ?? '未知'}，释放额度 ${released.toFixed(2)}。`
            : '未能核对券商成交明细，本次不释放额度；可用 lb_orders 再确认状态。') +
          `\n结果：${JSON.stringify(shape)}`
        )
      } catch (error) {
        const message = explainError(error)
        audit(auditFile, { event: 'cancel.broker-paper', mode, orderId, ok: false, message })
        throw new Error(message)
      }
    }

    if (mode === 'paper') {
      const localPaper = paper.state.orders.find((o) => o.id === orderId)
      assertCancelScope(localPaper?.pipeline)
      const result = paper.cancel(orderId)
      audit(auditFile, { event: 'cancel.paper', mode, orderId, ok: result.ok, code: result.code ?? null })
      if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
      const shape = cancelShape(result.order || localPaper)
      const released = releaseUnfilledNotional(result.order || localPaper, shape.filled, { unbumpDaily, unbumpPipelineDaily })
      persistState()
      if (released > 0) {
        audit(auditFile, { event: 'cancel.daily-released', mode, orderId, released })
      }
      return `${result.message}\n结果：${JSON.stringify(shape)}`
    }

    const local = paper.state.orders.find((o) => o.id === orderId)
    assertCancelScope(local?.pipeline)
    const liveRows = journalScope(persisted.liveOrders, 'live').rows
    const liveRow = liveIntentFor(liveRows, orderId)
    assertCancelScope(liveRow?.pipeline)
    if (local) {
      const result = paper.cancel(orderId)
      audit(auditFile, { event: 'cancel.paper', mode, orderId, ok: result.ok, code: result.code ?? null })
      if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
      const shape = cancelShape(result.order || local)
      const released = releaseUnfilledNotional(result.order || local, shape.filled, { unbumpDaily, unbumpPipelineDaily })
      persistState()
      if (released > 0) {
        audit(auditFile, { event: 'cancel.daily-released', mode, orderId, released })
      }
      return `${result.message}（这是模拟账本里的单，实盘模式下也在这里撤）\n结果：${JSON.stringify(shape)}`
    }

    // CANCEL_ANY was rejected above: the tool path can never override ownership,
    // so an order that is not ours stops here regardless of the confirm argument.
    if (!isOurLiveOrder(liveRows, orderId)) {
      throw new Error(
        `[ORDER_NOT_OURS] 订单 ${orderId} 不在本插件的实盘订单记录里（可能是券商端人工单，或超过 7 天已过期的旧记录）。` +
          '撤别人的单要由人确认后带 confirm="CANCEL_ANY"。',
      )
    }

    const creds = await requireCredentials()
    const { trade } = contexts(creds)
    // Record the intent before touching the broker: if the audit log is not
    // writable we must not cancel an order we cannot account for.
    auditStrict(auditFile, { event: 'cancel.live', mode, orderId, phase: 'request' })
    try {
      await withTimeout(trade.cancelOrder(orderId), quoteTimeoutMs, '撤单')
      const truth = await cancelledOrderTruth(trade, orderId, { withTimeout, timeoutMs: quoteTimeoutMs })
      const released = releaseCancelQuota(liveRow, truth)
      const shape = truth
        ? { canceled: true, filled: truth.filled, remaining: truth.filled === null ? null : truth.quantity - truth.filled }
        : { canceled: true, filled: null, remaining: null, confirmed: false }
      return (
        `已向长桥提交撤单请求：${orderId}。` +
        (truth
          ? `已核对券商回报：成交 ${shape.filled ?? '未知'}，剩余 ${shape.remaining ?? '未知'}，释放额度 ${released.toFixed(2)}。`
          : '未能核对券商成交明细，本次不释放额度；可用 lb_orders 再确认状态。') +
        `\n结果：${JSON.stringify(shape)}`
      )
    } catch (error) {
      const message = explainError(error)
      audit(auditFile, { event: 'cancel.live', mode, orderId, ok: false, message })
      throw new Error(message)
    }
  }
}
