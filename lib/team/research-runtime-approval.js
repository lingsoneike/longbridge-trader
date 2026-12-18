// Host-only admission data. This module must not be part of the release
// assets whose identity it approves. See the 2026-12-19 four-cell review in
// docs/investment-acceptance.md. This is not a release or credential grant.
const approvals = Object.freeze([{"version":"0.3.0-rc.4","adapter":"sdk-v1","desktopSha256":"4223910850626b0d523d61d3196ff5404fe232597e6bc29e1e44fca19ce0f96e","asarSha256":"715c9f5238f0a22f374506f3c529efb6f5085119703e8a7acc47e1982f58f80e","assetsSha256":"78221a0cf17b9ecd1cd214e4a64a47a91cc85afcad4ae42735e4635d8cb55401"}])

const versions = new Set(['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4'])
const keys = ['version', 'adapter', 'desktopSha256', 'asarSha256', 'assetsSha256']
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value)

function normalize(identity) {
  if (identity === null || typeof identity !== 'object' || Array.isArray(identity)) return null
  if (Object.keys(identity).length !== keys.length || !keys.every(key => Object.hasOwn(identity, key))) return null
  const { version, adapter, desktopSha256, asarSha256, assetsSha256 } = identity
  if (!versions.has(version) || adapter !== 'sdk-v1') return null
  if (![desktopSha256, asarSha256, assetsSha256].every(digest)) return null
  return { version, adapter, desktopSha256, asarSha256, assetsSha256 }
}

export function isResearchRuntimeApproved(identity) {
  try {
    const candidate = normalize(identity)
    if (!candidate) return false
    const rows = []
    const seen = new Set()
    for (const row of approvals) {
      const approved = normalize(row)
      if (!approved) return false
      const fingerprint = keys.map(key => approved[key]).join('\0')
      if (seen.has(fingerprint)) return false
      seen.add(fingerprint)
      rows.push(approved)
    }
    return rows.filter(row => keys.every(key => row[key] === candidate[key])).length === 1
  } catch {
    return false
  }
}
