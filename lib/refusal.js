// `[CODE] message` refusals, split into the fields the pre-trade table wants.
export function splitRefusal(text, fallback) {
  if (!text) return { ok: true, code: null, reason: null }
  const raw = String(text).trim()
  const match = /^\[([A-Z][A-Z0-9_]*)\]\s*([\s\S]*)$/.exec(raw)
  return {
    ok: false,
    code: match ? match[1] : fallback,
    reason: (match ? match[2] : raw).trim(),
  }
}
