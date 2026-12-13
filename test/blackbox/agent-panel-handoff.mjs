// Only the offline Host fixture is used. No mode change or operator action:
// exercise scope invalidation with an isolated scope instead of a trading API.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup, gate, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { createAgentPanelHandoff } from '../../lib/agent-panel-handoff.js'
import { READ_ONLY_TOOLS, visibleToolNames } from '../../lib/tool-catalog.js'

const s = suite('blackbox-agent-panel-handoff')
const topics = ['account', 'orders', 'proposals', 'pairing', 'research', 'pilots', 'pipelines', 'crews', 'knowledge', 'settings', 'diagnostics']
const name = 'lb_panel_request'
const fake = installFakeBroker()
const credentialsFile = join(home(), 'fake.json')
writeFileSync(credentialsFile, JSON.stringify({ appKey: 'fake', appSecret: 'fake', accessToken: fakeToken('paper') }))
const config = {
  mode: 'paper', paperOnly: true, toolExposure: 'read-only', credentialsFile,
  publicQuotes: false, useCli: false, watchdog: { enabled: false },
  paperFile: join(home(), 'paper.json'), auditFile: join(home(), 'audit.log'),
}
const app = await boot(config)
const tool = app.tools.get(name)
const snapshotPath = '/api/longbridge-trader/snapshot'
async function snapshot() {
  const res = await app.call(snapshotPath)
  assert.equal(res.status, 200)
  return res.json.data
}

s.test('read-only adds only closed-schema navigation and keeps the snapshot gated', async () => {
  assert.deepEqual([...app.tools.keys()].sort(), [...READ_ONLY_TOOLS, name].sort())
  assert.deepEqual([...app.routes.keys()].sort(), ['/api/longbridge-trader/action', '/api/longbridge-trader/mode', snapshotPath])
  assert.deepEqual(Object.keys(tool.parameters.properties), ['topic'])
  assert.equal(tool.parameters.additionalProperties, false)
  assert.deepEqual(tool.parameters.required, ['topic'])
  assert.deepEqual(tool.parameters.properties.topic.enum, topics)
  assert.match(tool.description, /专用工具/)
  assert.match(tool.description, /orders: lb_orders/)
  assert.deepEqual(new Set(tool.description.match(/lb_[a-z_]+/g)), new Set(READ_ONLY_TOOLS))
  const scoped = createAgentPanelHandoff({ scope: () => ({ mode: 'broker-paper', epoch: 2 }) })
  const relevant = ['lb_agent_paper_request_replace', 'lb_agent_paper_pairing', 'lb_knowledge_send_for_review', 'lb_pipeline', 'lb_crew', 'lb_agent_paper_propose']
  const guide = scoped.forTools([...relevant, 'unknown_tool'].map(name => ({ name })))
  assert.deepEqual(new Set(guide.description.match(/lb_[a-z_]+/g)), new Set(relevant))
  assert.doesNotMatch(guide.description, /unknown_tool/)
  assert.equal(guide.execute, scoped.definition.execute)
  scoped.dispose()
  assert.equal((await snapshot()).agentPanelRequest, null)
  gate.admitted = false
  try { assert.equal((await app.call(snapshotPath)).status, 403) } finally { gate.admitted = true }
})

s.test('all topics replace the one navigation hint without executing or granting anything', async () => {
  const before = await snapshot()
  const initialLedger = readFileSync(config.paperFile)
  const ids = new Set()
  for (const topic of topics) {
    const started = Date.now()
    const reply = await tool.execute({ topic }, {})
    assert.match(reply, /未执行任何操作/)
    const data = await snapshot()
    const hint = data.agentPanelRequest
    assert.deepEqual(Object.keys(hint).sort(), ['expiresAt', 'id', 'mode', 'topic'])
    assert.equal(hint.topic, topic)
    assert.equal(hint.mode, 'paper')
    assert.match(hint.id, /^[a-f0-9-]{36}$/)
    ids.add(hint.id)
    assert.ok(hint.expiresAt >= started + 300_000 && hint.expiresAt <= Date.now() + 300_000)
    for (const key of ['mode', 'capabilities', 'agentPaperPairingAvailable', 'account', 'orders', 'pipelines', 'crews', 'localPaperOperatorTickets', 'brokerPaperOperatorTickets']) {
      assert.deepEqual(data[key], before[key], key)
    }
  }
  assert.equal(ids.size, topics.length)
  assert.deepEqual(fake.state.submitted, [])
  assert.deepEqual(fake.state.cancelled, [])
  assert.deepEqual(readFileSync(config.paperFile), initialLedger)
  assert.equal(existsSync(`${config.auditFile}.calls`), false)
})

s.test('invalid, injected, or cancelled requests do not replace the current hint', async () => {
  const before = (await snapshot()).agentPanelRequest
  for (const input of [undefined, null, [], 'orders', {}, Object.create({ topic: 'orders' }),
    Object.assign(Object.create({ confirm: true }), { topic: 'orders' }),
    { get topic() { throw new Error('topic getter must not execute') } },
    { topic: 'orders\n' }, { topic: 'confirm' }, { topic: ['account'] }, { topic: { action: 'orders' } },
    ...['action', 'confirm', 'payload', 'message', 'id', 'mode', 'epoch', 'expiresAt', '__proto__'].map(key => ({ topic: 'orders', [key]: 'extra' })),
  ]) await assert.rejects(tool.execute(input, {}), /\[PANEL_TOPIC\]/)
  await assert.rejects(tool.execute({ topic: 'orders' }, { signal: AbortSignal.abort() }), /\[CANCELLED\]/)
  assert.deepEqual((await snapshot()).agentPanelRequest, before)
})

s.test('expiry is enforced in the HTTP snapshot even before the timer fires', async () => {
  const now = Date.now
  const hint = (await snapshot()).agentPanelRequest
  try {
    Date.now = () => hint.expiresAt
    assert.equal((await snapshot()).agentPanelRequest, null)
  } finally { Date.now = now }
  assert.equal((await snapshot()).agentPanelRequest, null)
})

s.test('both mode mismatch and same-mode epoch rollover discard hints', async () => {
  const scope = { mode: 'paper', epoch: 1 }
  const isolated = createAgentPanelHandoff({ scope: () => scope, output: tool.output })
  try {
    await isolated.definition.execute({ topic: 'settings' })
    scope.mode = 'broker-paper'
    assert.equal(isolated.snapshot(), null)
    scope.mode = 'paper'
    assert.equal(isolated.snapshot(), null)
    await isolated.definition.execute({ topic: 'orders' })
    scope.epoch += 2
    assert.equal(isolated.snapshot(), null)
  } finally { isolated.dispose() }
})

s.test('unload unregisters the tool and invalidates outstanding references', async () => {
  await tool.execute({ topic: 'account' })
  await app.stop()
  assert.equal(app.tools.has(name), false)
  await assert.rejects(tool.execute({ topic: 'account' }), /\[CANCELLED\]/)
})

s.test('no hint survives restart; custom exposure never bypasses the status gate', async () => {
  for (const toolsets of [{ market: true }, {}, { intel: true }]) {
    const other = await boot({ ...config, toolExposure: 'custom', toolsets })
    try {
      const expected = visibleToolNames('custom', toolsets)
      if (toolsets.market) expected.add(name)
      assert.deepEqual(new Set(other.tools.keys()), expected)
      assert.equal((await other.call(snapshotPath)).json.data.agentPanelRequest, null)
    } finally { await other.stop(); await other.close() }
  }
})

try { await s.run() } finally {
  await app.close()
  fake.restore()
  cleanup()
}
