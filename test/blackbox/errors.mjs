// Validation and refusal contracts for every tool: each of these calls must be
// refused offline, without touching a broker or writing a ledger row. This is
// the cheap half of the tool surface — the branches a caller hits by mistyping
// or by trying to do a human-only action from an agent.
import assert from 'node:assert/strict'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup } from './_env.mjs'

const s = suite('blackbox-errors')
const app = await boot({ mode: 'paper', verifyEvidence: false, publicQuotes: false })

async function tool(name, args) {
  const definition = app.tools.get(name)
  assert.ok(definition, `${name} is registered`)
  try {
    const text = await definition.execute(args, {})
    return { ok: true, text: String(text ?? '') }
  } catch (error) {
    return { ok: false, text: error?.message || String(error) }
  }
}

async function action(body) {
  const result = await app.call('/api/longbridge-trader/action', { method: 'POST', body })
  assert.equal(result.status, 200, `${body.action} → ${result.status} ${result.text}`)
  return result.data
}

async function refuses(name, args, why) {
  const result = await tool(name, args)
  assert.equal(result.ok, false, `${name} should refuse: ${why}`)
  return result.text
}

s.test('proposal validation refuses every malformed shape', async () => {
  await action({
    action: 'pipeline-create',
    pipeline: { pool: 'short', capital: 200000, currency: 'HKD', theme: '校验用管线', symbols: ['700.HK'], markets: ['HK'] },
  })
  const base = { role: 'short', pipeline: 'PL000001', symbol: '700.HK', side: 'buy', quantity: 100, orderType: 'LO', price: 400, thesis: '校验分支', confidence: 0.7 }
  assert.match(await refuses('lb_propose', { ...base, symbol: '' }, 'missing symbol'), /SYMBOL|标的|不能为空/)
  assert.match(await refuses('lb_propose', { ...base, side: 'hold' }, 'bad side'), /SIDE|方向/)
  assert.match(await refuses('lb_propose', { ...base, quantity: 0 }, 'zero quantity'), /QUANTITY|数量/)
  assert.match(await refuses('lb_propose', { ...base, orderType: 'XX' }, 'bad order type'), /ORDER_TYPE|类型/)
  assert.match(await refuses('lb_propose', { ...base, confidence: 0.99 }, 'confidence without evidence'), /CONFIDENCE|证据/)
})

s.test('review and execute refuse unknown tickets', async () => {
  assert.match(await refuses('lb_review', { ticketId: 'T999999' }, 'unknown review'), /NOT_FOUND|没有/)
  assert.match(await refuses('lb_execute_ticket', { ticketId: 'T999999' }, 'unknown execute'), /NOT_FOUND|没有/)
})

s.test('human-only tools refuse even with otherwise valid arguments', async () => {
  assert.match(await refuses('lb_pipeline', { action: 'create', pool: 'short', capital: 100000, theme: 'x' }, 'pipeline create'), /HUMAN_ONLY|人的操作|面板/)
  assert.match(await refuses('lb_crew', { action: 'rotate', pipeline: 'PL000001', crew: 'CR000001' }, 'crew rotate'), /HUMAN_ONLY|人的|面板/)
  assert.match(await refuses('lb_allocate', { rationale: '黑盒校验', confidence: 0.9 }, 'allocate'), /HUMAN_ONLY|人的|面板/)
  assert.match(await refuses('lb_evidence', { action: 'drop', evidenceId: 'E000001', confirm: 'DROP' }, 'evidence drop'), /HUMAN_ONLY|人的|面板/)
})

s.test('evidence, forecasts, guard, rebalance and admin refusals', async () => {
  assert.match(await refuses('lb_forecast', { action: 'settle', forecastId: 'F999999', price: 1 }, 'unknown forecast'), /NOT_FOUND|没有/)
  assert.match(await refuses('lb_rebalance', { action: 'apply' }, 'rebalance without confirmation'), /CONFIRM|confirm|确认/i)
  assert.match(await refuses('lb_paper_reset', { confirm: 'reset' }, 'paper reset phrase'), /CONFIRM|confirm|RESET|确认/i)
  assert.match(await refuses('lb_vault_seal', { confirm: 'seal' }, 'vault seal phrase'), /CONFIRM|confirm|SEAL|确认/i)
  assert.match(await refuses('lb_corporate_action', { action: 'split', symbol: '700.HK', ratio: 0 }, 'split ratio'), /RATIO|比例/)
})

s.test('quotes, orders and cancel refuse malformed requests', async () => {
  assert.match(await refuses('lb_quote', { symbols: [] }, 'no symbols'), /SYMBOL|标的|不能为空/)
  assert.match(await refuses('lb_orders', { scope: 'detail' }, 'detail without id'), /ORDER|订单/)
  assert.match(await refuses('lb_cancel_order', { orderId: 'NOPE' }, 'unknown cancel'), /NOT_FOUND|没有|ORDER/)
})

await s.run()
await app.stop()
await app.close()
cleanup()
