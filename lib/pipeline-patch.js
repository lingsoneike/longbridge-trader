// Editing an existing pipeline from the panel. Only these fields are patchable;
// the whitelist is intentional (money and pool come from create, and the caps are
// re-validated by the caller). The over-limit warning is a function because the
// handler must not silently accept a cap below the current exposure.

const PATCHABLE = ['name', 'kind', 'riskLevel', 'theme', 'currency', 'markets', 'symbols', 'caps', 'note']

export function pipelinePatch(patch) {
  const source = patch && typeof patch === 'object' ? patch : {}
  const clean = {}
  for (const key of PATCHABLE) {
    if (source[key] !== undefined) clean[key] = source[key]
  }
  return clean
}

export function pipelineLimitWarning({ view, money }) {
  const exposure = (Number(view?.exposure?.marketValue) || 0) + (Number(view?.exposure?.restingNotional) || 0)
  const cap = Number(view?.caps?.maxNotional || 0)
  if (!(exposure > cap)) return null
  return (
    `当前敞口 ${money(exposure, view.currency)} 已超过新额度 ${money(cap, view.currency)}：` +
    '不会强平，但降回额度以内之前不能再买。'
  )
}
