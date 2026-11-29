import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createReviewTool, REVIEW_DESCRIPTION, REVIEW_PARAMETERS } from '../../lib/tools/review.js'

const TS = Date.parse('2026-11-30T02:00:00Z')

function base(overrides = {}) {
  const calls = { allowance: [], review: [], audit: [], persisted: 0, exposure: [] }
  const ticket = {
    id: 'T000001',
    status: 'proposed',
    role: 'short',
    pipeline: 'PL000001',
    book: null,
    fields: { symbol: '700.HK', side: 'Sell', quantity: 100, price: 410 },
    snapshot: { lastDone: 412.4 },
    createdAt: TS - 60_000,
    expiresAt: TS + 600_000,
    evidence: { evidenceIds: ['E000001'], effective: 0.8, cap: 0.9 },
  }
  const tool = createReviewTool({
    getTicket: () => ticket,
    pipelineById: (_all, id) => (id === 'PL000001' ? { id, name: '港股互联网', enabled: true, symbols: ['700.HK'], crewRequired: false } : null),
    pipelines: [],
    crewScope: () => ({ ok: true }),
    crews: {},
    poolAllowance: (...args) => {
      calls.allowance.push(args)
      return { available: 100000, currency: 'HKD', enforced: true }
    },
    effectiveMode: () => 'live',
    assertPoolAllowance: () => {},
    assertExposureRoom: (order) => calls.exposure.push(order),
    currencyOfSymbol: () => 'HKD',
    paperCredentials: async () => null,
    brokerPaperHeldQty: async () => null,
    liveHeldQty: async () => 100,
    reviewTicket: (id, options) => {
      calls.review.push({ id, options })
      return {
        ok: true,
        ticket: { ...ticket, status: 'approved', expiresAt: TS + 300_000, evidence: { evidenceIds: ['E000001'] } },
      }
    },
    settings: { approvalTtlMs: 300_000, marketHolidays: [], minConfidence: 0.65 },
    dailyCount: () => 1,
    dailyNotionalToday: () => 41000,
    poolLabelFor: () => '短线池（HKD）',
    reducesRisk: () => true,
    limitsEnforced: () => true,
    sessionState: () => ({ session: 'open', open: true }),
    marketOf: () => 'HK',
    sessionNow: () => TS,
    audit: (_file, entry) => calls.audit.push(entry),
    auditFile: 'audit.jsonl',
    persistState: () => true,
    formatConfidence: () => '置信度：80%（证据封顶 90%）',
    ticketSummary: (t) => `${t.id} ${t.fields.symbol} ${t.fields.side} ${t.fields.quantity}`,
    ts: () => '2026-11-30 10:05:00',
    ticketStateToken: () => ({ allowedNextActions: ['lb_execute_ticket'] }),
    recentOrders: [],
    ...overrides,
  })
  return { tool, calls, ticket }
}

const s = suite('tool-review')

s.test('empty ticketId is refused before any lookup', async () => {
  const { tool } = base()
  await assert.rejects(() => tool({ ticketId: '  ' }), /ticketId 不能为空/)
})

s.test('a vanished pipeline refuses the ticket', async () => {
  const { tool } = base({ pipelineById: () => null })
  await assert.rejects(() => tool({ ticketId: 'T000001' }), /\[PIPELINE_UNKNOWN\]/)
})

s.test('a disabled pipeline refuses the ticket', async () => {
  const { tool } = base({ pipelineById: (_all, id) => ({ id, name: 'x', enabled: false, symbols: ['700.HK'] }) })
  await assert.rejects(() => tool({ ticketId: 'T000001' }), /\[PIPELINE_DISABLED\]/)
})

s.test('crew scope failure is surfaced with its code', async () => {
  const { tool } = base({ crewScope: () => ({ ok: false, code: 'CREW_REQUIRED', message: '需要团队凭证。' }) })
  await assert.rejects(() => tool({ ticketId: 'T000001' }), /\[CREW_REQUIRED\] 需要团队凭证/)
})

s.test('a rejected review maps a used ticket to ALREADY_USED and audits it', async () => {
  const { tool, calls, ticket } = base({
    getTicket: () => ({ ...ticket, status: 'used' }),
    reviewTicket: () => ({ ok: false, code: 'NOT_PROPOSED', message: '不在 proposal 状态。' }),
  })
  await assert.rejects(() => tool({ ticketId: 'T000001' }), /\[ALREADY_USED\] 驳回/)
  assert.equal(calls.audit.at(-1).approved, false)
})

s.test('success reads the live holding, persists and renders the next action', async () => {
  const { tool, calls } = base()
  const text = await tool({ ticketId: 'T000001' })
  assert.match(text, /审核通过：T000001 700\.HK Sell 100/)
  assert.match(text, /状态：approved ｜ 可行下一步：lb_execute_ticket/)
  assert.equal(calls.review[0].options.reduceRisk, true)
  assert.equal(calls.review[0].options.poolAvailable, 100000)
})

s.test('persist failure after approval is a hard error', async () => {
  const { tool } = base({ persistState: () => false })
  await assert.rejects(() => tool({ ticketId: 'T000001' }), /\[PERSIST_FAILED\]/)
})

s.test('a shadow ticket skips the live pool and is executed unlimited', async () => {
  const { tool, calls, ticket } = base({
    getTicket: () => ({ ...ticket, book: 'broker-paper' }),
    effectiveMode: () => 'paper',
  })
  const text = await tool({ ticketId: 'T000001' })
  assert.equal(calls.allowance.length, 0)
  assert.equal(calls.review[0].options.unlimited, true)
  assert.match(text, /账本：影子单/)
})

await s.run()
