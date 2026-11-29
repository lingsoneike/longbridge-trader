// Normalise what the panel's pool-allocation form sends.
//
// The form may send weights, directives, neither, or a partial pair. The rules
// are the tool's rules: weights must be given together, directives only carry
// the fields actually supplied, and a missing confidence falls back to the
// configured floor (evidence capping happens later).

function refusal(code, message) {
  return { refusal: { status: 400, code, message } }
}

function pickText(input, key, patch, target) {
  if (input[key] !== undefined) patch[target] = String(input[key])
}

export function allocateInput(input = {}) {
  const weightsGiven = input.shortWeight !== undefined || input.longWeight !== undefined
  if (weightsGiven && (input.shortWeight === undefined || input.longWeight === undefined)) {
    return refusal('BAD_WEIGHT', '两池权重必须同时给：短线 + 长线 = 1。')
  }

  const short = {}
  const long = {}
  pickText(input, 'shortNote', short, 'note')
  pickText(input, 'longNote', long, 'note')
  if (input.shortFocus !== undefined) short.focus = input.shortFocus
  if (input.longFocus !== undefined) long.focus = input.longFocus
  if (input.shortMaxPositions !== undefined) short.maxNewPositions = input.shortMaxPositions
  if (input.longMaxPositions !== undefined) long.maxNewPositions = input.longMaxPositions

  const directives = {}
  if (Object.keys(short).length) directives.short = short
  if (Object.keys(long).length) directives.long = long

  return {
    weights: weightsGiven ? { short: Number(input.shortWeight), long: Number(input.longWeight) } : null,
    directives,
  }
}

/** The confidence the allocator claims; a missing/zero value uses the floor. */
export function allocateClaimed(confidence, floor) {
  const claimed = Number(confidence)
  return Number.isFinite(claimed) && claimed > 0 ? claimed : floor
}
