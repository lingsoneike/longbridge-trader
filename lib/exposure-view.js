// Exposure is "what the broker account already has at risk", including orders
// placed outside this plugin. The pool budget is configured in the base
// currency, so each exposure currency needs its own converted budget before
// the two can be compared at all.

import { brokerExposure, exposureGate, describeExposure } from './exposure.js'
import { toCurrency } from './fx.js'

export function totalBudgetBase(baseRows) {
  return (baseRows || []).reduce((sum, row) => sum + (Number(row.budgetBase) || 0), 0)
}

export function exposureBudgets(exposure, view) {
  const totalBase = totalBudgetBase(view?.base)
  const budgets = {}
  for (const code of exposure?.currencies || []) {
    const converted = totalBase > 0 ? toCurrency(totalBase, code, view?.fx) : null
    budgets[code] = converted ? converted.value : null
  }
  return budgets
}

export function exposureBlock({
  brokerLike,
  positions,
  orders,
  priceMap = {},
  baseRows,
  fx = null,
  prospective = null,
  currencyOf,
}) {
  if (!brokerLike) return null
  const exposure = brokerExposure({ positions, orders, priceMap, currencyOf })
  const budgets = exposureBudgets(exposure, { base: baseRows, fx })
  const gate = exposureGate({ exposure, budgets, prospective })
  return {
    byCurrency: exposure.byCurrency,
    currencies: exposure.currencies,
    committed: exposure.committed,
    heldValue: exposure.heldValue,
    openBuyNotional: exposure.openBuyNotional,
    unpriced: exposure.unpriced,
    gate,
    label: describeExposure(exposure, gate),
  }
}
