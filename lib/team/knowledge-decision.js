// A collaboration run without a trusted facts adapter must not infer facts from quotes or prose.
export function checkCollaborationKnowledge(pipeline, symbols, knowledge) {
  const cards = knowledge.filter(row => row.state === 'published' && row.rule)
    .map(({ id, version, rule }) => ({ ...rule, id, version, state: 'published', pipeline }))
  return symbols.map(symbol => ({ symbol, ...evaluateKnowledge({ pipeline, symbol, cards, facts: {} }) }))
}

// Shadow-only evaluator. Evidence references explain a decision but never grant it.
export function evaluateKnowledge({ pipeline, symbol, cards = [], facts = {}, now = Date.now() }) {
  const applicable = cards.filter(card => card.state === 'published' && (card.pipeline === pipeline || (card.pipeline === 'shared' && card.symbol === symbol)) &&
    (card.symbol === symbol || card.symbol === null) &&
    (card.expiresAt === null || (Number.isFinite(card.expiresAt) && card.expiresAt > now)))
  const rules = applicable.map(({ id, version }) => ({ id, version }))
  const missing = new Set()
  const evidence = new Set()
  let allow = false
  let deny = false
  for (const card of applicable) {
    if (!['allow-proposal', 'deny'].includes(card.effect) || !Array.isArray(card.conditions) || !card.conditions.length) {
      missing.add(`invalid-rule:${card.id}`)
      continue
    }
    let matches = true
    for (const { key, equals, maxAgeMs } of card.conditions) {
      const fact = Object.hasOwn(facts, key) ? facts[key] : undefined
      if (!fact || typeof fact.value !== 'boolean' || typeof equals !== 'boolean' ||
          !Number.isFinite(fact.at) || fact.at <= 0 || fact.at > now || !Number.isSafeInteger(maxAgeMs) ||
          maxAgeMs <= 0 || now - fact.at > maxAgeMs) {
        missing.add(key)
        matches = false
        continue
      }
      if (Array.isArray(fact.evidenceIds)) for (const id of fact.evidenceIds) if (/^E\d{6,}$/.test(id)) evidence.add(id)
      if (fact.value !== equals) matches = false
    }
    if (matches && card.effect === 'deny') deny = true
    if (matches && card.effect === 'allow-proposal') allow = true
  }
  const decision = deny ? 'no-trade' : missing.size ? 'insufficient-data' : allow ? 'allow-proposal' : 'no-trade'
  return { decision, rules, missing: [...missing], evidenceIds: [...evidence], readOnly: true }
}
