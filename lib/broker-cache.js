/** A per-mode TTL cache with an explicit stale/fallback policy.
 *
 *  Broker reads are slow and the panel polls; caching is fine, but a failed
 *  refresh must not silently show nothing when a recent answer exists, and it
 *  must not show the other venue's answer when the mode changed. The policy is
 *  injected so orders (seconds, merged view) and performance (minutes, stats)
 *  share one implementation. */
export function createCachedFetcher({
  ttlMs,
  now = Date.now,
  modeOf = () => null,
  accountOf = () => null,
  load,
  errorMessage = (error) => String(error?.message || error),
  staleNote = (ageMs) => `（显示 ${Math.max(0, Math.round(ageMs / 1000))} 秒前的数据）`,
  fallback = (note, at) => ({ note, at }),
}) {
  let cached = null
  let generation = 0
  let requestId = 0
  async function fetchCached(...args) {
    const at = now()
    const mode = modeOf(...args)
    const account = accountOf(...args)
    const startedIn = generation
    const matches = () => startedIn === generation && cached && cached.mode === mode && cached.account === account
    if (matches() && at - cached.at < ttlMs) return cached.result
    const id = ++requestId
    try {
      const result = await load(...args)
      // A response started before invalidation or superseded by a successful
      // newer request is still returned to its caller, but cannot seed the cache.
      if (startedIn === generation && (!cached || cached.id < id)) cached = { result, at, mode, account, id }
      return result
    } catch (error) {
      const message = errorMessage(error)
      if (matches()) return { ...cached.result, note: `${message}${staleNote(now() - cached.at)}` }
      return fallback(message, at)
    }
  }
  fetchCached.invalidate = () => {
    generation++
    cached = null
  }
  return fetchCached
}
