// Black-box contract for the panel routes (the human side of the plugin).
//
// The panel talks to /snapshot, /mode and /action only. These checks drive the
// pipeline and crew editors — create → update → toggle → detail → remove — and
// the read-only views, all through the same HTTP surface the browser uses.
import assert from 'node:assert/strict'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup } from './_env.mjs'

const s = suite('blackbox-routes')
const app = await boot({ mode: 'paper', verifyEvidence: false, publicQuotes: false, useCli: false })

async function action(body) {
  const result = await app.call('/api/longbridge-trader/action', { method: 'POST', body })
  return { status: result.status, data: result.json?.data, error: result.json?.error, text: result.text }
}

async function ok(body) {
  const result = await action(body)
  assert.equal(result.status, 200, `${body.action} → ${result.status} ${result.text}`)
  return result.data
}

s.test('pipeline create/update/toggle/detail/remove through the panel', async () => {
  const created = await ok({
    action: 'pipeline-create',
    pipeline: { pool: 'short', capital: 120000, currency: 'HKD', theme: '港股半导体', symbols: ['700.HK'], markets: ['HK'] },
  })
  const id = created.pipeline.id
  assert.match(id, /^PL\d{6}$/)

  const updated = await ok({
    action: 'pipeline-update',
    pipeline: id,
    confirm: 'UPDATE',
    patch: { theme: '港股科技', symbols: ['700.HK', '9988.HK'] },
  })
  assert.equal(updated.pipeline.symbols.length, 2)

  const detail = await ok({ action: 'pipeline-detail', pipeline: id })
  assert.equal(detail.pipeline.id, id)
  assert.ok(Array.isArray(detail.timeline))

  const toggled = await ok({ action: 'pipeline-toggle', pipeline: id, enabled: false })
  assert.equal(toggled.pipeline.enabled, false)

  const removed = await ok({ action: 'pipeline-remove', pipeline: id, confirm: 'DELETE' })
  assert.equal(removed.removed, true)
})

s.test('crew open → prompt → detail → rotate → close → remove', async () => {
  const created = await ok({
    action: 'pipeline-create',
    pipeline: { pool: 'long', capital: 200000, currency: 'HKD', theme: '港股银行', symbols: ['9988.HK'], markets: ['HK'] },
  })
  const id = created.pipeline.id

  const opened = await ok({ action: 'crew-open', pipeline: id, name: '黑盒团队' })
  const crewId = opened.crew.id
  assert.match(crewId, /CR\d+/)
  assert.ok(String(opened.brief || '').length > 0, 'opening a crew returns its brief')

  const prompt = await ok({ action: 'crew-prompt', pipeline: id })
  assert.match(String(prompt.prompt || prompt.text || JSON.stringify(prompt)), /crew|凭证/i)

  const detail = await ok({ action: 'crew-detail', crew: crewId })
  assert.match(JSON.stringify(detail), /黑盒团队/)

  const rotated = await ok({ action: 'crew-rotate', crew: crewId })
  assert.ok(JSON.stringify(rotated).length > 0)

  const closed = await ok({ action: 'crew-close', crew: crewId })
  assert.ok(closed)

  const removed = await ok({ action: 'crew-remove', crew: crewId, confirm: 'DELETE' })
  assert.equal(removed.removed, true)
})

s.test('read-only panel views answer without touching the broker', async () => {
  const scan = await ok({ action: 'guard-scan' })
  assert.ok(Array.isArray(scan.rows))
  const plan = await ok({ action: 'rebalance-plan' })
  assert.ok(plan && typeof plan === 'object')
  const reset = await ok({ action: 'reset-paper-limits' })
  assert.ok(reset)
})

s.test('a wrong confirm word is refused with a coded error', async () => {
  const created = await ok({
    action: 'pipeline-create',
    pipeline: { pool: 'short', capital: 50000, currency: 'HKD', theme: '测试', symbols: ['700.HK'], markets: ['HK'] },
  })
  const bad = await action({ action: 'pipeline-remove', pipeline: created.pipeline.id, confirm: 'yes' })
  assert.equal(bad.status, 400)
  assert.equal(bad.error.code, 'CONFIRM_REQUIRED')
})

s.test('position-close refuses a missing paper position before any quote', async () => {
  const result = await action({ action: 'position-close', symbol: '700.HK', confirm: 'CLOSE 700.HK' })
  assert.equal(result.status, 404)
  assert.equal(result.error.code, 'NO_POSITION')
})

s.test('an unknown action names refresh and the real actions', async () => {
  const bad = await action({ action: 'not-a-real-action' })
  assert.equal(bad.status, 400)
  assert.equal(bad.error.code, 'BAD_ACTION')
  assert.match(bad.error.message, /^action 只能是 refresh \/ .*pipeline-create/)
  assert.match(bad.error.message, /crew-open/)
  assert.match(bad.error.message, /position-close/)
})

await s.run()
await app.stop()
await app.close()
cleanup()
