// Broker order normalisation.
//
// Longbridge returns order objects in several shapes (todayOrders, historyOrders,
// and partially-filled states in between). The panel needs one row shape, one set
// of Chinese status labels, and one rule for "can I cancel this from here".
// Keeping that mapping pure makes it testable without a broker connection —
// which is the whole reason it lives here instead of inside uiSnapshot.
import { num } from './format.js'

// A local copy of lib/tooling.js:enumName on purpose: tooling.js pulls in the
// host tool package, and this module is meant to be testable under plain node.
function enumName(enumObject, value) {
  if (!enumObject) return String(value ?? '')
  for (const [key, member] of Object.entries(enumObject)) {
    if (member === value) return key
  }
  return String(value ?? '')
}

/** States where the broker still holds the order (so it can still be cancelled). */
export const BROKER_OPEN_STATUS = new Set([
  'WaitToNew',
  'PendingSubmit',
  'Submitted',
  'New',
  'PartialFilled',
  'PendingCancel',
  // The SDK also parks orders in replace/cancel-pending states; live-journal
  // already treats these as pending. Missing them here made such an order
  // vanish from the panel between the request and the acknowledgement.
  'WaitToReplace',
  'PendingReplace',
  'WaitToCancel',
  'DelayedNotReported',
])

export const BROKER_STATUS_LABEL = {
  WaitToNew: '待提交',
  PendingSubmit: '提交中',
  Submitted: '已报',
  New: '未成交',
  PartialFilled: '部分成交',
  Filled: '已成交',
  PendingCancel: '撤单中',
  WaitToReplace: '待改单',
  PendingReplace: '改单中',
  WaitToCancel: '撤单待报',
  DelayedNotReported: '延迟上报',
  Canceled: '已撤单',
  Rejected: '已拒绝',
  Expired: '已过期',
}

/**
 * Turn an OrderStatus value (often an enum integer) into its SDK name.
 * `enumObject` is passed in rather than loaded here so this module stays pure.
 */
export function brokerStatusName(enumObject, value) {
  try {
    return enumName(enumObject, value)
  } catch {
    return String(value ?? '')
  }
}

/**
 * Normalise one broker order into the row the panel renders.
 *
 * `ours` says whether this plugin submitted it; only our own orders may be
 * cancelled from the panel — a broker-app/manual order belongs to a human.
 */
export function brokerOrderRow(order, options = {}) {
  const { venue = null, ours = false, pool = null, statusName = (value) => String(value ?? '') } = options
  const id = String(order?.orderId || '').trim()
  const status = statusName(order?.status)
  const rawPrice = order?.price
  return {
    id,
    symbol: String(order?.symbol || '').trim().toUpperCase(),
    side: order?.side === 2 || order?.side === 'Sell' ? 'Sell' : 'Buy',
    quantity: num(order?.quantity),
    executed: num(order?.executedQuantity),
    price: rawPrice === null || rawPrice === undefined ? null : num(rawPrice),
    status,
    statusLabel: BROKER_STATUS_LABEL[status] || status || '未知',
    open: BROKER_OPEN_STATUS.has(status),
    at: order?.submittedAt ?? order?.updatedAt ?? null,
    ours: Boolean(ours),
    cancelable: Boolean(ours) && BROKER_OPEN_STATUS.has(status),
    venue,
    pool: pool || null,
    note: order?.msg || order?.remark || '',
    // Kept separately so reconciliation can join on the `lbt:<ticket>` marker
    // even when the broker also puts text of its own in `msg`.
    remark: String(order?.remark || ''),
  }
}

/**
 * An intent the broker never acknowledged has no orderId. Hiding it would make an
 * unknown submission look like nothing happened, so it becomes a row that says so.
 */
export function unknownIntentRow(intent, venue) {
  return {
    id: '',
    symbol: String(intent?.symbol || '').toUpperCase(),
    side: intent?.side === 'Sell' ? 'Sell' : 'Buy',
    quantity: num(intent?.quantity),
    executed: 0,
    price: null,
    status: 'Unknown',
    statusLabel: intent?.state === 'submitting' ? '提交中/未知' : '结果未知',
    open: false,
    unknown: true,
    at: intent?.at || null,
    ours: true,
    cancelable: false,
    venue,
    pool: intent?.pipeline || null,
    note: intent?.clientRequestId ? `crid ${String(intent.clientRequestId).slice(0, 8)}` : '',
  }
}

/**
 * Merge broker-listed orders with unacknowledged intents and count them.
 * Returns only the rows worth showing (open + unknown); counts cover everything.
 */
export function mergeBrokerOrders({ rows = [], intents = [], venue = null, now = Date.now() }) {
  const unknown = (intents || [])
    .filter((row) => row && !row.orderId && row.state !== 'rejected')
    .filter((row) => (venue === 'broker-paper' ? row.venue === 'broker-paper' : row.venue !== 'broker-paper'))
    .slice(-10)
    .map((row) => unknownIntentRow(row, venue))
  const all = [...(rows || []), ...unknown]
  const open = all.filter((row) => row.open || row.unknown)
  return {
    rows: open,
    // Every listed order, not just the open ones: reconciliation has to see a
    // fill that happened while the panel was closed, and a settled order is
    // exactly what it needs to find.
    all,
    counts: {
      total: all.length,
      open: open.length,
      filled: all.filter((row) => row.status === 'Filled').length,
      rejected: all.filter((row) => row.status === 'Rejected').length,
    },
    note: null,
    at: now,
  }
}
