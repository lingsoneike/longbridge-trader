// Read-only checks. Never re-run the startup loaders: they can quarantine a
// corrupt file. A pristine installation may not have written either file yet.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

function itemCheck({ file, state, missing, recovered }) {
  let required = !missing
  return () => {
    if (recovered) return false
    try {
      const bytes = readFileSync(file, 'utf8')
      required = true
      const raw = JSON.parse(bytes)
      // Version-less v1 ledgers are supported by the original loaders.
      if (!Array.isArray(raw?.items) || ('version' in raw && raw.version !== 1)) return false
      const seq = 'seq' in raw ? raw.seq : 0
      if (!Number.isSafeInteger(seq) || seq < 0 || seq !== state.seq) return false
      return isDeepStrictEqual(raw.items, JSON.parse(JSON.stringify(state.items)))
    } catch (err) {
      if (err.code !== 'ENOENT') required = true
      return !required && state.seq === 0 && state.items.length === 0
    }
  }
}

export function createReviewProblem(forecasts, evidence) {
  const checkForecasts = itemCheck(forecasts), checkEvidence = itemCheck(evidence)
  return () => {
    if (!checkForecasts()) return '预判记录无法核对，暂停复盘。请先核对本地记录。'
    if (!checkEvidence()) return '证据记录无法核对，暂停复盘。请先核对本地记录。'
    return null
  }
}

// Render synchronously after the final check. An extra await here would allow
// another mode change between verifying the scope and consuming the results.
export async function withReviewQuotes(start, { scope, paper, checkedLocalLedger, reviewProblem, optionalQuotes }, render) {
  function problem() {
    if (start.mode !== 'paper') return null // existing live shadow-only performance view
    if (checkedLocalLedger() !== paper) return '本地模拟账本无法核对，暂停复盘。请先核对账本，不要按零成交处理。'
    return reviewProblem?.()
  }
  const before = problem()
  if (before) return before
  const book = start.mode === 'paper' ? JSON.stringify(paper.state) : null
  const quotes = (await optionalQuotes()) || {}
  const end = scope()
  if (end.mode !== start.mode || end.epoch !== start.epoch) return '账户模式已切换，本次复盘已作废。'
  const after = problem()
  if (after) return after
  if (book !== null && book !== JSON.stringify(paper.state)) return '本地模拟账本已更新，本次复盘已作废。'
  return render(quotes)
}
