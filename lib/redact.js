// Credential and token redaction for audit logs and tool errors.
//
// The plugin sees three kinds of secrets: the Longbridge app key / secret /
// access token, a crew token, and the DPAPI-sealed file contents. None of them
// may reach an audit line, a thrown error, or a panel string. Redaction is
// best-effort by key name and by shape; it is a guard rail, not a vault.

const SENSITIVE_KEY =
  /^(?:app_?key|app_?secret|access_?token|refresh_?token|id_?token|token|secret|password|passwd|authorization|cookie|private_?key|signing_?key|hmac|bearer|credential|credentials|dpapi)$/i

const MAX_DEPTH = 8
const MAX_ITEMS = 500

/** Mask the value part of a credential-looking URL query string. */
function maskQuery(text) {
  return text.replace(
    /([?&](?:app_?key|app_?secret|access_?token|refresh_?token|token|secret|password|api_?key|apikey)=)[^&#\s"']*/gi,
    '$1***',
  )
}

/** Mask `user:password@host` in a URL. */
function maskUserinfo(text) {
  return text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1***:***@')
}

/**
 * Redact one string:
 *  - `Bearer xyz` header values
 *  - credential-shaped URL query parameters
 *  - `user:pass@` URL userinfo
 *  - JWT-shaped values (`eyJ...`) and long base64-ish secrets prefixed `sk-`
 */
export function redactText(value) {
  if (typeof value !== 'string' || !value) return value
  let out = value
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer ***')
  out = maskUserinfo(out)
  out = maskQuery(out)
  out = out.replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g, '***')
  out = out.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, 'sk-***')
  return out
}

/**
 * Deep-redact a value for logging.
 * Sensitive keys are replaced wholesale; strings are passed through `redactText`.
 * Cycles are cut, and both depth and breadth are capped so a huge broker payload
 * cannot blow up the audit line.
 */
export function redactValue(value, depth = 0) {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactText(value)
  if (typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[depth]'
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ITEMS).map((item) => redactValue(item, depth + 1))
  }
  const out = {}
  let count = 0
  for (const [key, item] of Object.entries(value)) {
    if (count >= MAX_ITEMS) {
      out._truncated = true
      break
    }
    count += 1
    out[key] = SENSITIVE_KEY.test(String(key)) ? '***' : redactValue(item, depth + 1)
  }
  return out
}

/** True when `key` looks like a credential field name. */
export function isSensitiveKey(key) {
  return SENSITIVE_KEY.test(String(key || ''))
}
