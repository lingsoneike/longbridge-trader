// Deep-path contract for the admin/intel tools that the happy-path suites do
// not reach: evidence, forecasts, learning, crews, guard/rebalance, corporate
// actions and the CLI-backed backtest. Offline, fake broker only.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup, home } from './_env.mjs'
import { installFakeBroker } from './_fake.mjs'

// One already-verified filing, seeded before boot: verification needs network,
// the scoring path does not.
const evidenceDir = join(home(), '.dsh', 'longbridge-trader')
mkdirSync(evidenceDir, { recursive: true })
writeFileSync(join(evidenceDir, 'evidence.json'), JSON.stringify({
  version: 1,
  seq: 1,
  items: [{
    id: 'E000001',
    url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1129/2026112900001.pdf',
    title: '700.HK 中期业绩公告',
    symbol: '700.HK',
    direction: 'bullish',
    kind: 'filing',
    publishedAt: new Date().toISOString(),
    verified: true,
  }],
}))

const s = suite('blackbox-admin')
const app = await boot({ mode: 'paper', verifyEvidence: false, publicQuotes: false, useCli: true, cliPath: 'fake-longbridge' })
const broker = installFakeBroker()

// Tool handlers answer a string on success and throw a `[CODE] message` on
// refusal; the suite treats both as observable outcomes.
async function tool(name, args) {
  const definition = app.tools.get(name)
  assert.ok(definition, `${name} is registered`)
  try {
    const text = await definition.execute(args, {})
    return { ok: true, text: String(text ?? '') }
  } catch (error) {
    return { ok: false, text: error?.message || String(error), code: error?.code }
  }
}

s.test('evidence add/list/drop round-trips', async () => {
  const added = await tool('lb_evidence', { action: 'add', url: 'https://www1.hkexnews.hk/listedco/listconews/sehk/2026/1129/2026112900002.pdf', title: '700.HK 回购公告', symbol: '700.HK', direction: 'bullish' })
  assert.match(added.text, /E\d+/)
  const id = (added.text.match(/E\d+/) || [])[0]
  globalThis.__evidenceId = id
  const list = await tool('lb_evidence', { action: 'list', symbol: '700.HK' })
  assert.match(list.text, /700\.HK/)
  // Dropping evidence is a human decision: the tool refuses, the panel is where it happens.
  const dropped = await tool('lb_evidence', { action: 'drop', evidenceId: id, confirm: 'DROP' })
  assert.match(dropped.text, /HUMAN_ONLY/)
})

s.test('forecast create → list → settle', async () => {
  const created = await tool('lb_forecast', {
    action: 'create', symbol: '700.HK', direction: 'up', horizonDays: 5, confidence: 0.7, thesis: '黑盒回归用预判',
    evidenceIds: ['E000001'],
  })
  assert.match(created.text, /F\d+/)
  assert.match(created.text, /基准价 .*（来源：/)
  const id = (created.text.match(/F\d+/) || [])[0]
  const list = await tool('lb_forecast', { action: 'list' })
  assert.match(list.text, /700\.HK/)
  const settled = await tool('lb_forecast', { action: 'settle', forecastId: id, price: 430 })
  assert.match(settled.text, /结算|命中|未命中/)
})

s.test('learning status and evaluate', async () => {
  const status = await tool('lb_learn', { action: 'status' })
  assert.match(status.text, /样本|模型/)
  const evaluated = await tool('lb_learn', { action: 'evaluate' })
  assert.match(evaluated.text, /Brier|样本|评估/)
  for (const action of ['apply', 'revert']) {
    const result = await tool('lb_learn', { action, note: 'human-approved' })
    assert.equal(result.ok, false)
    assert.match(result.text, /HUMAN_ONLY/)
  }
  assert.equal((await tool('lb_learn', {action:'status'})).text, status.text)
})

s.test('crews through the tool surface', async () => {
  // Pipelines are created by a human in the panel; the crew tool takes over from there.
  const created = await app.call('/api/longbridge-trader/action', {
    method: 'POST',
    body: { action: 'pipeline-create', pipeline: { pool: 'short', capital: 100000, currency: 'HKD', theme: '黑盒短线', symbols: ['700.HK'], markets: ['HK'] } },
  })
  assert.equal(created.status, 200, created.text)
  const pipeline = created.json.data.pipeline.id
  const opened = await tool('lb_crew', { action: 'open', pipeline, name: '工具团队' })
  assert.match(opened.text, /CR\d+/)
  const crew = (opened.text.match(/CR\d+/) || [])[0]
  const listed = await tool('lb_crew', { action: 'list' })
  assert.match(listed.text, /CR\d{6}/)
  const prompted = await tool('lb_crew', { action: 'prompt', crew })
  assert.match(prompted.text, /crew|凭证/i)
  const closed = await app.call('/api/longbridge-trader/action', { method: 'POST', body: { action: 'crew-close', crew } })
  assert.equal(closed.status, 200, closed.text)
})

s.test('guard, rebalance, corporate actions and reset', async () => {
  const scan = await tool('lb_guard', { action: 'scan' })
  assert.match(scan.text, /巡检|无触发|触发/)
  const rebalance = await tool('lb_rebalance', { action: 'plan' })
  assert.match(rebalance.text, /偏离|再平衡|无需/)
  const dividend = await tool('lb_corporate_action', { action: 'dividend', symbol: '700.HK', perShare: 1.2 })
  assert.ok(dividend.text.length > 0)
  const reset = await tool('lb_paper_reset', { confirm: 'RESET' })
  assert.match(reset.text, /重置|清空|模拟/)
})

s.test('backtest reads klines through the CLI seam', async () => {
  const result = await tool('lb_backtest', { symbol: '700.HK', rule: 'ma', count: 120 })
  assert.match(result.text, /收益|回撤|胜率|K 线|历史/)
})

s.test('human-only and confirmation gates still refuse', async () => {
  const seal = await tool('lb_vault_seal', { confirm: 'nope' })
  assert.match(seal.text, /SEAL|确认/)
  const allocate = await tool('lb_allocate', { confidence: 0.8, rationale: '黑盒测试调仓' })
  assert.match(allocate.text, /HUMAN_ONLY/)
  const cancel = await tool('lb_cancel_order', { orderId: 'P999999' })
  assert.ok(cancel.ok || /ORDER|订单/.test(cancel.text))
})

await s.run()
broker.restore()
await app.stop()
await app.close()
cleanup()
