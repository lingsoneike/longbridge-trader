// Notional of the buy being proposed, for the prospective half of the exposure
// gate. Null when quantity or price is unusable: the gate then keeps its old
// meaning (existing exposure only) rather than refusing on a number nobody could
// compute.
import { currencyOfSymbol } from './risk.js'

/**
 * @param {{symbol?:string, quantity?:number|string, price?:number|string}} order
 * @param {(symbol:string)=>string} [currencyOf]
 * @returns {{currency:string, notional:number}|null}
 */
export function prospectiveNotionalOf(order, currencyOf = currencyOfSymbol) {
  const quantity = Number(order?.quantity)
  const price = Number(order?.price)
  if (!Number.isFinite(quantity) || quantity <= 0) return null
  if (!Number.isFinite(price) || price <= 0) return null
  return { currency: currencyOf(order.symbol), notional: quantity * price }
}
