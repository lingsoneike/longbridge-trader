/** Poll an order until its status leaves the pending set, or attempts run out.
 *  The broker status enum is numeric; callers inject `isPending` so the rule
 *  stays in live-journal and this loop stays a pure retry policy. */
export async function pollOrderDetail(orderId, {
  fetchDetail,
  isPending,
  attempts = 3,
  delayMs = 800,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!orderId) return null
  let last = null
  for (let i = 0; i < attempts; i += 1) {
    try {
      last = await fetchDetail(orderId)
    } catch {
      last = null
    }
    // Comparing String(7) against 'New' silently treated every real order as
    // settled on the first poll; only a numeric status is conclusive here.
    if (last && Number.isFinite(Number(last.status)) && !isPending(last.status)) break
    if (i < attempts - 1) await sleep(delayMs)
  }
  return last
}
