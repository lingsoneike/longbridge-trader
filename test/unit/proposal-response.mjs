import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { proposalResponse } from '../../lib/proposal-response.js'

const s = suite('proposal-response')

const base = () => ({
  ticket: { id: 'T1', symbol: '700.HK', side: 'Buy', quantity: 100, price: 412.4, currency: 'HKD', status: 'proposed', fields: {}, expiresAt: 0, createdAt: 0, book: 'paper' },
  ticketSummary: () => '700.HK 买入 100 股 @ 412.40',
  snapshot: { lastDone: 412.4, prevClose: 410, at: 1_700_000_000_000, source: 'feed' },
  price: (v) => Number(v).toFixed(2),
  ts: () => '2026-11-30 10:00',
  FEED_SOURCE: 'feed',
  CLI_SOURCE: 'cli',
  poolLabelFor: () => '短线池（HKD）',
  role: 'short',
  allowance: { currency: 'HKD', enforced: true, available: 50000 },
  money: (v, c) => `${Number(v).toFixed(2)} ${c}`,
  pipelineLabel: () => 'PL000001 港股（短线池）',
  pipeline: { id: 'PL000001', direction: { label: '港股' }, caps: {} },
  describeDirection: () => '港股',
  capsText: () => '单笔 25%',
  pipeCheck: { notional: 41240, currency: 'HKD', enforced: true },
  crewCheck: { crew: { id: 'CR1' } },
  confidenceLines: () => ['置信度：80%'],
  info: {},
  fields: { symbol: '700.HK' },
  sizingLines: () => ['仓位：2%'],
  plan: {},
  sizing: {},
  sizingEquity: 100000,
  currency: 'HKD',
  shadowNote: null,
  book: 'paper',
  effectiveMode: () => 'paper',
  directive: { note: '只做当日强势股' },
  args: { thesis: 'x'.repeat(300) },
  ticketStateToken: () => ({ allowedNextActions: ['lb_review', 'lb_cancel_order'] }),
})

s.test('live-mode proposal lists snapshot, pool, pipeline and next actions', () => {
  const text = proposalResponse({ ...base(), book: null, effectiveMode: () => 'live' })
  assert.match(text, /提案 T1 已创建：700\.HK 买入 100 股 @ 412\.40/)
  assert.match(text, /快照：最新 412\.40，昨收 410\.00，取于 2026-11-30 10:00（腾讯公开行情，非长桥）/)
  assert.match(text, /资金池：短线池（HKD）可用 50000\.00 HKD/)
  assert.match(text, /管线：PL000001 港股（短线池）｜方向 港股｜单笔上限 单笔 25%｜本单名义 41240\.00 HKD/)
  assert.match(text, /｜团队 CR1/)
  assert.match(text, /实盘执行：审核通过后/)
  assert.match(text, /状态：proposed ｜ 可行下一步：lb_review、lb_cancel_order/)
  assert.ok(!text.includes('依据：' + 'x'.repeat(300)), 'thesis is clamped to 200 chars')
})

s.test('broker-paper and paper books explain the shadow lane without a confirm code', () => {
  const broker = proposalResponse({ ...base(), book: 'broker-paper' })
  assert.match(broker, /影子单执行：审核通过后，lb_execute_ticket 会把订单提交到长桥模拟账户/)
  assert.ok(!broker.includes('确认码'))
  const paper = proposalResponse({ ...base(), book: 'paper' })
  assert.match(paper, /只写入本地模拟账本/)
})

s.test('a missing snapshot and no directive still produce a usable message', () => {
  const text = proposalResponse({
    ...base(),
    snapshot: null,
    directive: {},
    shadowNote: '⚠️ 影子单',
  })
  assert.match(text, /快照：无行情（仅限价单可继续）/)
  assert.match(text, /⚠️ 影子单/)
  assert.ok(!text.includes('本池指令：'))
})

await s.run()
