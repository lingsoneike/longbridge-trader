// Strictly a synthetic fixture, not a generic model prompt gateway.
export function readScopedNativeFixtureInput(text, role) {
  const prefix = 'scoped-research:'
  if (typeof text !== 'string' || text.length > 1024 || !text.startsWith(prefix) || !['reader', 'reviewer'].includes(role)) return null
  const handoff = role === 'reader' ? null : 'reader-deny'
  try {
    const id = JSON.parse(text.slice(prefix.length))?.context?.rules?.[0]?.id
    if (typeof id !== 'string' || !/^K-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\s\S])/u.test(id)) return null
    const context = { schema: 'longbridge-research-input-v1', symbols: ['700.HK'], rules: [{ id, version: 2,
      symbol: '700.HK', effect: 'deny', conditions: [{ key: 'fixture', equals: true, maxAgeMs: 120000 }], expiresAt: null }],
    factsAvailable: false, orderAuthority: false }
    return text === prefix + JSON.stringify({ role, context, handoff }) ? id : null
  } catch { return null }
}
