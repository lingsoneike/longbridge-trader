// "Can this pipeline's nominal cap still fit its pool budget?" — the check that
// keeps a panel user from building twelve 200k pipelines on a 45/55 split.
//
// The arithmetic is small; the dependencies are not (pool view, pipeline list,
// FX conversion, money formatting). They are injected so the rule can be tested
// without a ledger, a state file, or an exchange rate.

/**
 * @param {object} deps
 * @param {string[]} deps.poolIds accepted pool ids, in display order
 * @param {(mode:string, priceMap:object)=>object} deps.poolView
 * @param {(poolId:string|null, options?:object)=>Array} deps.pipelineList
 * @param {Record<string,string>} deps.labels pool id → label
 * @param {Function} deps.convert availableInCurrency(baseRow, currency, fx)
 * @param {(value:number, currency:string)=>string} deps.money
 * @returns {(poolId:string, currency:string, addNotional:number, excludePipelineId?:string|null)=>string|null}
 */
export function createPoolQuotaHint({ poolIds, poolView, pipelineList, labels, convert, money }) {
  return function poolQuotaHint(poolId, currency, addNotional, excludePipelineId = null) {
    if (!poolIds.includes(poolId)) return null
    const view = poolView('paper', {})
    const baseRow = (view.base || []).find((item) => item.pool === poolId)
    // Pipeline caps are nominal amounts in one currency; the budget has to be
    // expressed in that same currency, converted from the base total.
    const converted = convert(
      baseRow ? { ...baseRow, availableBase: baseRow.budgetBase } : null,
      currency,
      view.fx,
    )
    if (!converted.ok) return `无法核实 ${poolId}（${currency}）预算：${converted.code}，暂不能新增承诺额度。`
    const budgetInCurrency = converted.value
    const committed = pipelineList(poolId, { enabledOnly: true })
      .filter((pipeline) => pipeline.id !== excludePipelineId && pipeline.currency === currency)
      .reduce((sum, pipeline) => sum + (Number(pipeline.caps?.maxNotional) || 0), 0)
    const total = committed + (Number(addNotional) || 0)
    if (total <= budgetInCurrency) return null
    return (
      `${labels[poolId] || poolId}（${currency}）预算 ${money(budgetInCurrency, currency)}，已分配给其它管线 ${money(committed, currency)}，` +
      `再加这条 ${money(addNotional, currency)} 会到 ${money(total, currency)}。先把别的管线调小/删掉，或让池拿到更多权益再建。`
    )
  }
}
