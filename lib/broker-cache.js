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
  load,
  errorMessage = (error) => String(error?.message || error),
  staleNote = (ageMs) => `（显示 ${Math.max(0, Math.round(ageMs / 1000))} 秒前的数据）`,
  fallback = (note, at) => ({ note, at }),
}) {
  let cached = null
  let cachedAt = 0
  let cachedMode
  async function fetchCached(...args) {
    const at = now()
    const currentMode = modeOf()
    if (cached && cachedMode === currentMode && at - cachedAt < ttlMs) return cached
    try {
      const result = await load(...args)
      cached = result
      cachedAt = at
      cachedMode = currentMode
      return result
    } catch (error) {
      const message = errorMessage(error)
      if (cachedMode === currentMode && cached) {
        return { ...cached, note: `${message}${staleNote(at - cachedAt)}` }
      }
      return fallback(message, at)
    }
  }
  fetchCached.invalidate = () => {
    cached = null
    cachedAt = 0
    cachedMode = undefined
  }
  return fetchCached
}
