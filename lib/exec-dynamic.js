/**
 * Re-check the two gates that can change while the earlier steps awaited a
 * quote, an allowance or a credential read:
 *
 *  - a protection lock may have opened after the proposal was reviewed;
 *  - reconcile may have gone unresolved, so the broker book no longer tells us
 *    whether another order already exists.
 *
 * Closing/reducing orders bypass both: refusing an exit is worse than the risk
 * the gate protects against. Neither failure burns the ticket.
 */
export function execDynamicRefusal({
  riskReducing = false,
  locks = [],
  lockReason = (lock) => lock?.reason || lock?.code || '保护锁',
  reconcileChecked = true,
  reconcileUnknown = 0,
  reconcileThreshold = 0,
  mode = 'live',
} = {}) {
  // An exit is never blocked by these gates: refusing to reduce risk is worse
  // than the exposure the lock or the ambiguous book represents.
  if (riskReducing) return null
  if (Array.isArray(locks) && locks.length) {
    return {
      code: 'PROTECTION_ACTIVE',
      message:
        `[PROTECTION_ACTIVE] 执行前复查发现保护锁：${locks.map(lockReason).join('；')}。` +
        '这笔开仓没有提交；平仓与撤单不受影响。',
    }
  }
  const count = Number(reconcileUnknown) || 0
  const threshold = Number.isFinite(Number(reconcileThreshold)) ? Number(reconcileThreshold) : 0
  if (!reconcileChecked) {
    return {
      code: 'RECONCILE_PENDING',
      message:
        `[RECONCILE_PENDING] 执行前复查时 ${mode} 模式还没有完成一次对账，无法确认有没有未回报的委托；` +
        '这笔开仓没有提交。平仓与撤单不受影响。',
    }
  }
  if (count > threshold) {
    return {
      code: 'RECONCILE_PENDING',
      message:
        `[RECONCILE_PENDING] 执行前复查：有 ${count} 笔意图还没对上券商委托（阈值 ${threshold}），` +
        '这笔开仓没有提交。平仓与撤单不受影响。',
    }
  }
  return null
}
