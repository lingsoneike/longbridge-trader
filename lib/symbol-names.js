// Company names are a nicety: a missing name must never fail a tool, and a
// failed lookup must not be retried on every card render. The cache keeps
// both answers (a name, or null) so one bad CLI read does not become a loop.

export function createSymbolNames({ cache = new Map(), cliReady, cliStatic, timeoutMs, binary }) {
  return async function symbolNames(symbols) {
    const out = new Map()
    const missing = []
    for (const raw of symbols || []) {
      const sym = String(raw || '').trim().toUpperCase()
      if (!sym) continue
      if (cache.has(sym)) out.set(sym, cache.get(sym))
      else if (!missing.includes(sym)) missing.push(sym)
    }

    if (missing.length && cliReady()) {
      try {
        const statics = cliStatic(missing.slice(0, 20), { timeoutMs, binary })
        for (const sym of missing) {
          const name = statics?.[sym]?.name ?? null
          cache.set(sym, name)
          out.set(sym, name)
        }
      } catch {
        // names are optional
      }
    }
    return out
  }
}
