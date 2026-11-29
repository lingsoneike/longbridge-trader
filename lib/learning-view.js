/** The learning card: how many labelled samples exist, how many are strong,
 *  and whether the model may retrain. `usableSamples` is the strong+weak total;
 *  passing the total avoids recomputing it when the caller already has it. */
export function learningView({
  model,
  usableSamples = [],
  strongSamples = [],
  minSamples,
  minHoldout,
  lastHistory = null,
}) {
  return {
    label: model.label,
    generation: model.generation || 0,
    source: model.source,
    samples: usableSamples.length,
    strong: strongSamples.length,
    weak: usableSamples.length - strongSamples.length,
    wins: strongSamples.filter((sample) => sample.win).length,
    minSamples,
    minHoldout,
    ready: strongSamples.length >= minSamples,
    last: lastHistory
      ? {
          action: lastHistory.action,
          at: lastHistory.at,
          generation: lastHistory.generation,
          note: lastHistory.note || '',
        }
      : null,
  }
}
