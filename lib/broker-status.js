// Broker order status naming without booting the SDK early.
//
// `lib/broker-orders.js` maps a numeric enum when given one; here we resolve the
// enum from the SDK lazily and always fall back to the raw value, because a
// missing SDK must not break order lists.
import { brokerStatusName as statusFrom } from './broker-orders.js'
import { loadSdk } from './sdk.js'

export function brokerStatusName(value, load = loadSdk) {
  try {
    return statusFrom(load().OrderStatus, value)
  } catch {
    return String(value ?? '')
  }
}
