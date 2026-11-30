// Live-intent reconciliation: what we asked the broker to do vs what the broker
// says happened.
//
// The plugin persists an intent before every broker call (clientRequestId, ticket,
// symbol, at). If the process dies or the network drops mid-call we cannot know
// whether the order landed. Until now those rows stayed "unknown" until something
// else touched them, and a bought-but-unreported fill looked exactly like a
// rejected one. This module turns both sides into one explicit answer:
//
//   matched     - the broker reports the order, the intent now carries its id/state
//   unknown     - old enough to have been reported, still absent: do not retry blindly
//   too-early   - submitted moments ago, the broker simply has not listed it yet
//   stale       - older than the retention window; dropped from the book
//
// It never invents a fill. "unknown" is a finding, not a failure to reconcile.

export const RECONCILE_GRACE_MS = 5 * 60_000
export const RECONCILE_STALE_MS = 3 * 24 * 60 * 60_000

/** Broker statuses that mean the order is over (filled fully / cancelled / rejected). */
const SETTLED = new Set(['Filled', 'Canceled', 'Rejected', 'Expired'])

/** Broker statuses that mean part of the order traded. */
const PARTIAL = new Set(['PartialFilled', 'PartiallyFilled'])

const OPEN = new Set([
  'WaitToNew',
  'PendingSubmit',
  'Submitted',
  'New',
  'PendingCancel',
  'WaitToCancel',
  'PendingReplace',
  'WaitToReplace',
  'DelayedNotReported',
])

/**
 * Map a broker order row onto the intent state the book understands.
 * @param {object} order broker order row (status is the SDK enum value)
 * @param {(value:any)=>string} statusName enum → name, injected so this stays pure
 */
export function intentStateFor(order, statusName = defaultStatusName) {
  const name = statusName(order?.status)
  if (SETTLED.has(name)) return name === 'Filled' ? 'filled' : 'settled'
  if (PARTIAL.has(name)) return 'partial'
  if (OPEN.has(name)) return 'accepted'
  return 'unknown'
}

function defaultStatusName(value) {
  if (typeof value === 'string') return value
  return String(value ?? '')
}

/** The durable join key both sides can see: the remark marker written at submit. */
export function remarkMarker(intent) {
  const ticketId = String(intent?.ticketId || '').trim()
  return ticketId ? `lbt:${ticketId}` : null
}

function orderIdOf(order) {
  return String(order?.orderId ?? order?.id ?? '').trim()
}

function filledOf(order) {
  // `executed` is the normalised row (lib/broker-orders.js); the rest are broker
  // shapes. Accept either so this works on both sides of the boundary.
  const raw = order?.executedQuantity ?? order?.filledQuantity ?? order?.executed
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

function priceOf(order) {
  const raw = order?.executedPrice ?? order?.avgPrice ?? order?.price
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

/** The normalised row puts the marker in `remark`; broker shapes put it in remark too. */
function remarkOf(order) {
  return String(order?.remark ?? order?.note ?? '')
}

/**
 * Parse an intent timestamp. The journal writes ISO strings while older rows
 * and tests may hold epoch milliseconds; `Number('2026-11-29T…')` is NaN, and
 * treating that as "no timestamp" used to age the row to Infinity and delete it
 * before the broker id could match. Returns epoch ms, or null when unparsable.
 */
export function intentTimeOf(intent) {
  for (const raw of [intent?.at, intent?.createdAt, intent?.submittedAt]) {
    if (raw === null || raw === undefined || raw === '') continue
    if (typeof raw === 'number') {
      if (Number.isFinite(raw) && raw > 0) return raw
      continue
    }
    const numeric = Number(raw)
    if (Number.isFinite(numeric)) {
      // 0 is the historical "no timestamp" sentinel, not 1970.
      if (numeric > 0) return numeric
      continue
    }
    const parsed = Date.parse(String(raw))
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

/**
 * Reconcile persisted intents against the broker's order list.
 *
 * @param {object} input
 * @param {Array} input.intents persisted.liveOrders
 * @param {Array} input.orders broker rows (today, plus history when available)
 * @param {number} [input.now]
 * @param {number} [input.graceMs] how long a submission may stay unreported
 * @param {number} [input.staleMs] retention window for settled intents
 * @param {(value:any)=>string} [input.statusName]
 * @returns {{patches:Array, unresolved:Array, matched:number, settled:number,
 *            unknown:number, stale:number, examined:number, at:number}}
 */
export function reconcileLiveIntents({
  intents,
  orders,
  now = Date.now(),
  graceMs = RECONCILE_GRACE_MS,
  staleMs = RECONCILE_STALE_MS,
  statusName = defaultStatusName,
} = {}) {
  const list = Array.isArray(intents) ? intents.filter((row) => row && typeof row === 'object') : []
  const rows = Array.isArray(orders) ? orders.filter((row) => row && typeof row === 'object') : []
  const byId = new Map()
  for (const order of rows) {
    const id = orderIdOf(order)
    if (id) byId.set(id, order)
  }
  const byMarker = new Map()
  for (const order of rows) {
    const remark = remarkOf(order)
    if (!remark) continue
    const match = remark.match(/lbt:[A-Za-z0-9_-]+/)
    if (match && !byMarker.has(match[0])) byMarker.set(match[0], order)
  }

  const patches = []
  const unresolved = []
  let matched = 0
  let settled = 0
  let unknown = 0
  let stale = 0

  for (const intent of list) {
    const at = intentTimeOf(intent)
    const age = at === null ? null : now - at
    // Match first, age second. Dropping by age before matching deleted exactly
    // the intents whose orders the broker had already reported.
    const orderId = String(intent.orderId || '').trim()
    const marker = remarkMarker(intent)
    const order = (orderId ? byId.get(orderId) : null) || (marker ? byMarker.get(marker) : null)

    if (!order) {
      const terminal = intent.state === 'filled' || intent.state === 'rejected'
      if (age !== null && age > staleMs) {
        // A settled intent may be cleared after retention. A live/unknown one is
        // the only trace of an order that may exist at the broker: keep it and
        // report it, never erase it.
        if (terminal) {
          stale += 1
          patches.push({
            clientRequestId: intent.clientRequestId,
            orderId: intent.orderId || null,
            state: intent.state,
            drop: true,
          })
        } else {
          unknown += 1
          unresolved.push({
            clientRequestId: intent.clientRequestId || null,
            orderId: orderId || null,
            ticketId: intent.ticketId || null,
            symbol: intent.symbol || null,
            ageMs: age,
            reason: 'STALE_UNRESOLVED',
          })
        }
        continue
      }
      const reason = age !== null && age < graceMs ? 'TOO_EARLY' : 'NOT_REPORTED'
      if (reason === 'NOT_REPORTED') unknown += 1
      unresolved.push({
        clientRequestId: intent.clientRequestId || null,
        orderId: orderId || null,
        ticketId: intent.ticketId || null,
        symbol: intent.symbol || null,
        ageMs: age,
        reason,
      })
      continue
    }

    matched += 1
    const state = intentStateFor(order, statusName)
    if (state === 'settled' || state === 'filled') settled += 1
    const patch = {
      clientRequestId: intent.clientRequestId || null,
      orderId: orderIdOf(order) || orderId || null,
      state,
      status: statusName(order?.status),
      filledQuantity: filledOf(order),
      lastPrice: priceOf(order),
      reconciledAt: now,
    }
    // Only emit a patch when something the book depends on actually changed;
    // the panel polls this every 15s and must not rewrite state each time.
    // Compare against the trimmed stored id: a persisted row that kept stray
    // whitespace would otherwise look "changed" on every single pass.
    const changed =
      patch.orderId !== (intent.orderId ? String(intent.orderId).trim() : null) ||
      patch.state !== intent.state ||
      patch.filledQuantity !== (intent.filledQuantity ?? null)
    if (changed) patches.push(patch)
  }

  return {
    patches,
    unresolved,
    matched,
    settled,
    unknown,
    stale,
    examined: list.length,
    at: now,
  }
}

/**
 * One-line description for the panel: never silent, and never claims certainty
 * about an order the broker has not confirmed.
 */
export function describeReconcile(result) {
  if (!result || !result.examined) return '没有待对账的券商委托。'
  if (result.unknown > 0) {
    return `${result.unknown} 笔提交结果未知（券商委托里找不到），不要当没成交，先查券商流水。`
  }
  const parts = [`${result.examined} 笔已对账`]
  if (result.settled) parts.push(`${result.settled} 笔已终结`)
  if (result.stale) parts.push(`${result.stale} 笔超期清理`)
  return `${parts.join('，')}；没有不确定项。`
}

/**
 * Pure gate decision for opening proposals (T4.9). Returns null when entries are
 * allowed, or the refusal message. Closing/reducing orders bypass it by design.
 */
export function reconcileGateRefusal({ checked, unknown, threshold = 0, mode = 'live' }) {
  const limit = Number.isFinite(Number(threshold)) ? Number(threshold) : 0
  if (!checked) {
    return `[RECONCILE_PENDING] ${mode} 模式下还没有完成一次对账，无法确认有没有未回报的委托。先刷新面板让插件对账（或调用 lb_status 查看），再提案开仓；平仓与撤单不受影响。`
  }
  const count = Number(unknown) || 0
  if (count > limit) {
    return `[RECONCILE_PENDING] 有 ${count} 笔意图还没对上券商委托（阈值 ${limit}），先处理或重跑对账；平仓与撤单不受影响。`
  }
  return null
}
