// White-box tests for lb_learn's rendering. Model fitting stays in lib/learning;
// these checks pin the wording operators read after a walk-forward run.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createLearningReport } from '../../lib/learning-report.js'

const report = createLearningReport({
  describeModel: (model) => [`模型第 ${model.generation ?? 0} 代`, `来源：${model.source || 'fit'}`],
  ts: (at) => new Date(at).toISOString(),
  table: (rows) => rows.map((r) => r.join(' | ')).join('\n'),
  limits: { minSamples: 20, minHoldout: 8, maxL1Drift: 0.3, brierMargin: 0.005, maxSamples: 500 },
})

const s = suite('learning-report')

s.test('status explains samples, weak rows and the next action', () => {
  const text = report.statusText({
    model: { generation: 3, source: 'fit' },
    samples: [
      { win: true, source: 'trade', weakReasons: ['no-snapshot'] },
      { win: false, source: 'forecast', weakReasons: ['no-snapshot', 'caller-price'] },
      { win: null, source: 'trade', weakReasons: [] },
    ],
    graded: { settled: 2, usable: [{ win: true }, { win: false }], weak: 1 },
    usableBySource: (source) => (source === 'trade' ? 1 : 1),
    latest: null,
    learningFile: 'C:/tmp/learning.json',
  })
  assert.match(text, /^模型第 3 代\n来源：fit/)
  assert.match(text, /校准样本：2 条已结算（成交 1、预判 1）；能用的 2 条里命中 1 条（50%）；上限 500 条。/)
  assert.match(text, /其中 1 条是弱样本、不参与拟合（没有证据快照 2、结算价是调用方给的 1）/)
  assert.match(text, /能用的样本 2 条，还不够拟合：至少 20 条有效、留出集至少 8 条。/)
  assert.match(text, /还没有调整过模型。/)
  assert.match(text, /文件：C:\/tmp\/learning.json/)
})

s.test('a passed evaluation prints both Brier columns and the candidate diff', () => {
  const text = report.evaluateText(
    {
      ok: true,
      reason: '留出集改善 0.012',
      verdict: 'accept',
      samples: 40,
      weak: 2,
      drift: 0.11,
      train: { n: 28, before: 0.22, brier: 0.2 },
      holdout: { n: 12, before: { brier: 0.25 }, after: { brier: 0.238 } },
      diff: ['权重 tier 上调'],
    },
    { samplesTotal: 42 },
  )
  assert.match(text, /^走查通过：留出集改善 0\.012/)
  assert.match(text, /留出 \| 12 \| 0\.2500 \| 0\.2380/)
  assert.match(text, /参数漂移 L1 0\.11（上限 0\.3）；留出集改善门槛 0\.005；判定 accept/)
  assert.match(text, /另有 2 条弱样本未计入/)
  assert.match(text, /候选模型改了什么：\n· 权重 tier 上调/)
  assert.match(text, /模型变更须人工批准/)
  assert.match(text, /训练 \| 28 \| 0\.2200 \| 0\.2000/)
  assert.doesNotMatch(text, /action=apply/)
})

s.test('a hold explains itself and an unready run reports the thresholds', () => {
  const hold = report.evaluateText(
    {
      ok: false,
      message: '漂移超过上限',
      reason: 'drift',
      verdict: 'hold',
      samples: 40,
      train: { n: 28, brier: 0.2 },
      holdout: { n: 12, before: { brier: 0.2 }, after: { brier: 0.21 } },
    },
    { samplesTotal: 40 },
  )
  assert.match(hold, /^走查不通过（hold）：漂移超过上限/)
  assert.match(hold, /这次不动模型/)
  const notReady = report.evaluateText({ code: 'NOT_ENOUGH_SAMPLES', message: '样本不足' }, { samplesTotal: 5 })
  assert.match(notReady, /走查还不能跑：样本不足/)
  assert.match(notReady, /门槛：有效样本至少 20 条/)
  assert.match(notReady, /现有 5 条记录/)
})

s.test('apply/revert lines and the history table keep their columns', () => {
  const applied = report.applyText(
    { generation: 4 },
    { reason: '通过', drift: 0.08, holdout: { before: { brier: 0.25 }, after: { brier: 0.238 } } },
    { entry: { diff: ['x'] } },
  )
  assert.match(applied, /^模型已升级到第 4 代：通过/)
  assert.match(applied, /留出集 Brier 0\.2500 → 0\.2380，漂移 0\.08/)
  assert.match(applied, /回滚到这一代之前/)

  const reverted = report.revertText({ generation: 3, model: { source: 'seed' } }, { entry: { note: '效果不好' } })
  assert.match(reverted, /已回滚：效果不好，现在是第 3 代（source=seed）/)

  assert.match(report.historyText([]), /还没有调整记录/)
  const history = report.historyText([
    { at: 0, action: 'apply', generation: 2, metrics: { samples: 30, trainBrier: 0.2, holdoutBefore: 0.25, holdoutAfter: 0.24, drift: 0.1 }, note: '第一次' },
  ])
  assert.match(history, /时间 \| 动作 \| 代 \| 样本 \| 训练 Brier \| 留出 前→后 \| 漂移 \| 备注/)
  assert.match(history, /1970-01-01T00:00:00\.000Z \| apply \| 2 \| 30 \| 0\.2000 \| 0\.2500 → 0\.2400 \| 0\.1 \| 第一次/)
})

await s.run()
