// lb_learn's text output: status, evaluation, apply/revert confirmation and the
// history table. The handler keeps only the file I/O and the model calls; these
// renderers are pure enough to test with hand-built results.

const WEAK_LABELS = {
  'no-snapshot': '没有证据快照',
  'caller-price': '结算价是调用方给的',
  'no-claimed': '没记申报置信度',
}

export function brierText(value) {
  return value === null || value === undefined ? '—' : Number(value).toFixed(4)
}

/**
 * @param {object} deps
 * @param {(model:object)=>string[]} deps.describeModel
 * @param {(at:number)=>string} deps.ts
 * @param {(rows:Array<Array<string>>)=>string} deps.table
 * @param {object} deps.limits {minSamples, minHoldout, maxL1Drift, brierMargin, maxSamples}
 */
export function createLearningReport({ describeModel, ts, table, limits }) {
  const { minSamples, minHoldout, maxL1Drift, brierMargin, maxSamples } = limits

  function statusText({ model, samples, graded, usableBySource, latest, learningFile }) {
    const strongWins = graded.usable.filter((sample) => sample.win).length
    const weakByReason = new Map()
    for (const sample of samples || []) {
      for (const reason of sample.weakReasons || []) {
        weakByReason.set(reason, (weakByReason.get(reason) || 0) + 1)
      }
    }
    const weakText = [...weakByReason.entries()]
      .map(([reason, count]) => `${WEAK_LABELS[reason] || reason} ${count}`)
      .join('、')
    return [
      ...describeModel(model),
      '',
      `校准样本：${graded.settled} 条已结算（成交 ${usableBySource('trade')}、预判 ${usableBySource('forecast')}）；` +
        `能用的 ${graded.usable.length} 条里命中 ${strongWins} 条` +
        `（${graded.usable.length ? ((strongWins / graded.usable.length) * 100).toFixed(0) : '—'}%）；上限 ${maxSamples} 条。`,
      graded.weak
        ? `其中 ${graded.weak} 条是弱样本、不参与拟合（${weakText}）：它们要么让预测恒等于下限，要么是人工喂价自己给自己打分。`
        : '没有弱样本：现有的样本都能真正约束模型。',
      graded.usable.length < minSamples
        ? `能用的样本 ${graded.usable.length} 条，还不够拟合：至少 ${minSamples} 条有效、留出集至少 ${minHoldout} 条。`
        : `能用的样本 ${graded.usable.length} 条：可以跑 lb_learn action=evaluate。`,
      latest
        ? `最近一次调整：${ts(latest.at)} ${latest.action} → 第 ${latest.generation} 代（${latest.note || '无备注'}）`
        : '还没有调整过模型。',
      `文件：${learningFile}`,
    ].join('\n')
  }

  function evaluateText(result, { samplesTotal }) {
    if (result.code === 'NOT_ENOUGH_SAMPLES' || result.code === 'HOLDOUT_TOO_SMALL') {
      return [
        `走查还不能跑：${result.message}`,
        `门槛：有效样本至少 ${minSamples} 条（没有证据快照、或结算价是调用方给的样本不算），留出集至少 ${minHoldout} 条（按 70/30 切分，最近 30% 做留出）。`,
        `现有 ${samplesTotal} 条已结算样本（成交与预判都算；弱样本会被扣掉）。`,
      ].join('\n')
    }
    const lines = [
      result.ok ? `走查通过：${result.reason}` : `走查不通过（hold）：${result.message || result.reason}`,
      '',
      table([
        ['集合', '样本', 'Brier（当前）', 'Brier（候选）'],
        // 训练集上「当前」和「候选」是同一份拟合，写两列会显得像两个数。
        ['训练', String(result.train?.n ?? '—'), brierText(result.train?.brier), '（同左，训练集不区分）'],
        ['留出', String(result.holdout?.n ?? '—'), brierText(result.holdout?.before?.brier), brierText(result.holdout?.after?.brier)],
      ]),
      `参数漂移 L1 ${result.drift ?? '—'}（上限 ${maxL1Drift}）；留出集改善门槛 ${brierMargin}；判定 ${result.verdict}`,
      result.weak ? `计入口径：有效样本 ${result.samples} 条，另有 ${result.weak} 条弱样本未计入。` : `计入口径：有效样本 ${result.samples} 条。`,
    ]
    if (result.diff?.length) lines.push('', '候选模型改了什么：', ...result.diff.map((row) => `· ${row}`))
    lines.push('', result.ok ? '要落地就 lb_learn action=apply（会重跑同一套走查再决定）。' : '这次不动模型：样本更多、更分散之后再试。')
    return lines.join('\n')
  }

  function applyText(learning, evaluation, applied) {
    return [
      `模型已升级到第 ${learning.generation} 代：${evaluation.reason}`,
      `留出集 Brier ${brierText(evaluation.holdout.before.brier)} → ${brierText(evaluation.holdout.after.brier)}，漂移 ${evaluation.drift}`,
      ...(applied.entry.diff || []).map((row) => `· ${row}`),
      '不满意可以 lb_learn action=revert 回滚到这一代之前。',
    ].join('\n')
  }

  function revertText(learning, reverted) {
    return `已回滚：${reverted.entry.note}，现在是第 ${learning.generation} 代（source=${learning.model.source}）。`
  }

  function historyText(history) {
    const shown = history.slice(-20).reverse()
    if (!shown.length) return '模型还没有调整记录：先把样本攒够再跑 evaluate。'
    return table([
      ['时间', '动作', '代', '样本', '训练 Brier', '留出 前→后', '漂移', '备注'],
      ...shown.map((entry) => [
        ts(entry.at),
        entry.action,
        String(entry.generation ?? '—'),
        String(entry.metrics?.samples ?? '—'),
        brierText(entry.metrics?.trainBrier),
        `${brierText(entry.metrics?.holdoutBefore)} → ${brierText(entry.metrics?.holdoutAfter)}`,
        String(entry.metrics?.drift ?? '—'),
        String(entry.note || '').slice(0, 30),
      ]),
    ])
  }

  return { statusText, evaluateText, applyText, revertText, historyText }
}
