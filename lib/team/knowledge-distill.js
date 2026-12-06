// Converts explicit rule annotations into an unpublished, reviewable candidate.
// Free-form prose remains source material, never an executable condition.
export function distillKnowledge(source) {
  if (typeof source !== 'string' || !source.trim() || source.length > 20000) throw new Error('Invalid knowledge source')
  const candidate = { source, title: '', symbol: null, effect: null, conditions: [], expiresAt: null }
  const warnings = []
  const seen = new Set()
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const annotation = /^@(title|symbol|effect|if)\s+(.*?)\s*$/.exec(line.trim())
    if (!line.trim().startsWith('@')) continue
    if (!annotation) { warnings.push(`第 ${index + 1} 行：无法识别的规则标记`); continue }
    const [, field, text] = annotation
    if (field !== 'if' && seen.has(field)) { warnings.push(`第 ${index + 1} 行：重复的 ${field}`); continue }
    seen.add(field)
    if (field === 'title' && text && text.length <= 200) candidate.title = text
    else if (field === 'symbol' && /^[A-Z0-9]{1,12}\.(HK|US)$/.test(text)) candidate.symbol = text
    else if (field === 'effect' && ['allow-proposal', 'deny'].includes(text)) candidate.effect = text
    else if (field === 'if') {
      const condition = /^([a-z][a-zA-Z0-9]{0,63})\s+(true|false)\s+(\d{1,8})$/.exec(text)
      const maxAgeMs = Number(condition?.[3])
      if (condition && maxAgeMs > 0 && maxAgeMs <= 86400000 && candidate.conditions.length < 16 && !candidate.conditions.some(c => c.key === condition[1])) {
        candidate.conditions.push({ key: condition[1], equals: condition[2] === 'true', maxAgeMs }); continue
      }
      warnings.push(`第 ${index + 1} 行：条件格式、数量或时效不正确`)
    } else warnings.push(`第 ${index + 1} 行：${field} 值无效`)
  }
  if (!candidate.title) warnings.push('缺少标题')
  if (!candidate.effect) warnings.push('缺少明确的允许或否决动作')
  if (!candidate.conditions.length) warnings.push('缺少可核对条件')
  return { candidate, warnings, readyForReview: warnings.length === 0, published: false }
}
