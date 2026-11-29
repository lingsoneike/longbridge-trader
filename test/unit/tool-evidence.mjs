import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createEvidenceTool } from '../../lib/tools/evidence.js'

const table = (rows) => rows.map((row) => row.join(' | ')).join('\n')

function harness({ items = [], saveOk = true, verifyItem = null, agg = null } = {}) {
  const evidenceState = { items: [...items] }
  const calls = { saved: 0, audits: [], aggregates: [] }
  const tool = createEvidenceTool({
    evidenceState,
    evidenceFile: '/tmp/evidence.json',
    saveEvidence: () => {
      calls.saved += 1
      return saveOk
    },
    addVerifiedEvidence: async (state, input) => {
      if (verifyItem && verifyItem.ok === false) return verifyItem
      const item = {
        id: 'E000042',
        symbol: input.symbol || null,
        url: input.url || null,
        pipelineId: input.pipelineId || null,
        tier: 'filing',
        tierLabel: '交易所/监管披露',
        base: 0.95,
        freshness: 0.9,
        score: 0.72,
        verified: true,
        ...(verifyItem || {}),
      }
      state.items.push(item)
      return { ok: true, item }
    },
    humanOnly: () => {
      throw new Error('[HUMAN_ONLY] 这个操作要在面板里做。')
    },
    scopePipeline: (pipeline, crew) => (crew ? 'PL000009' : pipeline ? String(pipeline).toUpperCase() : null),
    settings: {},
    audit: (file, entry) => calls.audits.push([file, entry]),
    auditFile: '/tmp/audit.jsonl',
    aggregate: (all, opts) => {
      calls.aggregates.push(opts)
      return agg || { strength: 0.72, independent: 2, cap: 0.72, conflict: false, unverified: 0, unverifiedCap: false }
    },
    scoreEvidence: () => 0.72,
    scopeCounts: () => ({ filing: 1 }),
    evidenceCountLine: () => 'filing 1 条',
    evidenceTableRows: (list) => list.map((item) => [item.id, item.tierLabel, '0.72', item.symbol || '全市场', 'bullish', '2026-01-01', item.pipelineId || '全账户', '标题']),
    clampLimit: (value, { zeroAsFallback }) => {
      const n = Math.round(Number(value) || 0)
      if (!n) return zeroAsFallback === false ? 1 : 20
      return Math.min(100, Math.max(1, n))
    },
    table,
    now: () => 1700000000000,
  })
  return { tool, evidenceState, calls }
}

const s = suite('tool-evidence')

s.test('drop is human-only and unknown actions are refused', async () => {
  const h = harness()
  await assert.rejects(() => h.tool({ action: 'drop', evidenceId: 'E1' }), /HUMAN_ONLY/)
  await assert.rejects(() => h.tool({ action: 'nope' }), /action 只能是 add \/ list \/ drop/)
})

s.test('add registers a verified source, audits it and prints the scope', async () => {
  const h = harness()
  const text = await h.tool({ action: 'add', symbol: '700.hk', url: 'https://example.com/a', crew: 'CR1' })
  assert.match(text, /已登记 E000042：交易所\/监管披露（基础分 0\.95，时效系数 0\.90，得分 0\.720）/)
  assert.match(text, /链接校验：通过/)
  assert.match(text, /归属：PL000009/)
  assert.match(text, /最多支撑置信度 72%/)
  assert.equal(h.calls.saved, 1)
  assert.equal(h.calls.audits[0][1].event, 'evidence.added')
  assert.equal(h.calls.audits[0][1].pipelineId, 'PL000009')
})

s.test('an unverified source is half-scored and says so', async () => {
  const h = harness({ verifyItem: { verified: false, verifyNote: 'fetch failed', score: 0.36 } })
  const text = await h.tool({ action: 'add', title: 'rumour' })
  assert.match(text, /链接校验：未通过／未做（fetch failed）/)
  assert.match(text, /得分按半价计/)
  assert.match(text, /适用范围：全市场/)
  assert.match(text, /归属：全账户级/)
})

s.test('a rejected verification does not save anything', async () => {
  const h = harness({ verifyItem: { ok: false, code: 'SHORT_LINK', message: '短链不算来源' } })
  await assert.rejects(() => h.tool({ action: 'add', url: 'https://t.co/x' }), /\[SHORT_LINK\] 短链不算来源/)
  assert.equal(h.calls.saved, 0)
})

s.test('a failed write rolls the in-memory evidence back', async () => {
  const h = harness({ items: [{ id: 'E1' }], saveOk: false })
  await assert.rejects(() => h.tool({ action: 'add', title: 'x' }), /\[SAVE_FAILED\] 证据没能写入 \/tmp\/evidence\.json/)
  assert.deepEqual(h.evidenceState.items, [{ id: 'E1' }])
})

s.test('list filters by symbol and scope, clamps the limit and explains unverified caps', async () => {
  const h = harness({
    items: [
      { id: 'E1', symbol: '700.HK', pipelineId: 'PL000001' },
      { id: 'E2', symbol: null, pipelineId: null },
      { id: 'E3', symbol: '9988.HK', pipelineId: 'PL000001' },
    ],
    agg: { strength: 0.3, independent: 1, cap: 0.6, conflict: true, unverified: 2, unverifiedCap: true },
  })
  const text = await h.tool({ action: 'list', symbol: '700.hk', pipeline: 'pl000001', limit: 0 })
  assert.match(text, /700\.HK 的证据（含全市场证据）：/)
  assert.match(text, /其中 2 条没有通过链接校验/)
  assert.match(text, /置信度上限被压到 60%/)
  assert.match(text, /库内分布：filing 1 条/)
  assert.deepEqual(h.calls.aggregates.at(-1), { symbol: '700.HK', scope: 'PL000001' })
})

await s.run()
