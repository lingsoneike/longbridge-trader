/**
 * lb_learn: the confidence-model calibration ledger. status/evaluate are
 * read-only; apply/revert mutate the in-memory model and persist it, rolling
 * back if the write fails. history prints past adjustments.
 */
export const LEARN_DESCRIPTION =
  '置信度模型的校准账本：把已结算的交易和预判当作带标签的样本，拟合「封顶跨度 + 前三来源权重」。' +
  'tier 基础分与独立佐证/冲突扣分是判断、不参与拟合（20 条样本调 12 个参数只是拟合噪声）。' +
  '没有证据快照、或结算价是调用方给的样本记为弱样本，不参与拟合。action=status 看当前模型与样本；' +
  'evaluate 跑一次走查（训练 70% / 留出 30%，留出集 Brier 必须改善 0.005 且参数漂移 ≤0.3）；' +
  'history 看调整记录。apply / revert 仅限人工批准；Agent 工具拒绝任何模型写入。'

export const LEARN_PARAMETERS = {
  action: { type: 'string', required: true, description: 'status / evaluate / history；apply / revert 返回 HUMAN_ONLY。' },
  note: { type: 'string', description: '保留参数，不能用于授权或确认。' },
}

export function createLearnTool({
  mutationGuard = () => {},
  currentModel,
  learning,
  learningReport,
  fitSamples,
  recordForecastSamples,
  evaluateLearning,
  applyModel,
  persistLearning,
  revertModel,
  audit,
  auditFile,
  learningFile,
}) {
  return async function executeLearn(args = {}) {
    const action = String(args.action || 'status').trim().toLowerCase()
    const model = currentModel()

    if (action === 'status') {
      return learningReport.statusText({
        model,
        samples: learning.samples,
        graded: fitSamples(learning.samples),
        usableBySource: (source) =>
          (learning.samples || []).filter((sample) => (sample.win === true || sample.win === false) && sample.source === source).length,
        latest: learning.history[learning.history.length - 1] || null,
        learningFile,
      })
    }

    if (action === 'evaluate') {
      // evaluate is read-only-ish on purpose: re-importing settled forecasts on
      // every call let the same sample be appended after a trim and made
      // repeated evaluates drift. apply re-imports before judging instead.
      const result = evaluateLearning(learning.samples, { current: model, consumedHoldout: learning.holdoutSeen || [] })
      return learningReport.evaluateText(result, { samplesTotal: learning.samples.length })
    }

    if (action === 'apply') {
      mutationGuard()
      recordForecastSamples()
      const evaluation = evaluateLearning(learning.samples, { current: model, consumedHoldout: learning.holdoutSeen || [] })
      if (!evaluation.ok) throw new Error(`[LEARNING_HOLD] ${evaluation.message || evaluation.reason}`)
      const learningBefore = JSON.parse(JSON.stringify(learning))
      const applied = applyModel(learning, evaluation, { note: args.note })
      if (!applied.ok) throw new Error(`[${applied.code}] ${applied.message}`)
      if (!persistLearning()) {
        Object.assign(learning, learningBefore)
        throw new Error(`[SAVE_FAILED] 模型没能写入 ${learningFile}，本次升级不生效。`)
      }
      audit(auditFile, {
        event: 'learning.applied',
        generation: learning.generation,
        metrics: applied.entry.metrics,
        note: args.note ? String(args.note).slice(0, 200) : null,
      })
      return learningReport.applyText(learning, evaluation, applied)
    }

    if (action === 'revert') {
      mutationGuard()
      const learningBefore = JSON.parse(JSON.stringify(learning))
      const reverted = revertModel(learning)
      if (!reverted.ok) throw new Error(`[${reverted.code}] ${reverted.message}`)
      if (!persistLearning()) {
        Object.assign(learning, learningBefore)
        throw new Error(`[SAVE_FAILED] 模型没能写入 ${learningFile}，本次回滚不生效。`)
      }
      audit(auditFile, { event: 'learning.reverted', generation: learning.generation, note: reverted.entry.note })
      return learningReport.revertText(learning, reverted)
    }

    if (action !== 'history') throw new Error('action 只能是 status / evaluate / apply / revert / history。')
    return learningReport.historyText(learning.history)
  }
}
