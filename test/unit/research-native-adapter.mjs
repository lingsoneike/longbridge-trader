import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bindResearchNativeAdapter, researchNativeRoles, researchNativeRoute } from '../../lib/team/research-native-adapter.js'

const context = { schema: 'longbridge-research-input-v1', symbols: ['700.HK'], rules: [], factsAvailable: false, orderAuthority: false }
const draft = JSON.stringify({ symbol: '700.HK', thesis: 'No corroborating facts.', confidence: 0.2 })
const collect = async function (stream) { const chunks = []; for await (const chunk of stream) chunks.push(chunk); return chunks }
const denied = { code: 'RESEARCH_NATIVE_DENIED' }

function fixture(override, inputContext = context) {
  let status, created, guard, adapter, cleanup
  const inventory = { providers: [{ id: researchNativeRoute.provider }], root: [], scoped: [] }
  const calls = [], native = new WeakMap()
  const transport = { async complete(input) {
    calls.push(input)
    return override ? override(input) : input.role === 'reader' ? 'no-trade' : draft
  } }
  bindResearchNativeAdapter({
    on(event, handler) {
      if (event === 'agent/status') status = handler
      else { assert.equal(event, 'agent/created'); created = handler }
    },
    effect(callback) { cleanup = callback() },
    llm: { listProviders: () => inventory.providers,
      registerAdapter(providers, value) { assert.deepEqual(providers, [researchNativeRoute.provider]); adapter = value; return () => {} } },
    tools: { getAll: agent => agent ? inventory.scoped : inventory.root, guard(handler) { guard = handler } },
  }, { context:inputContext, transport, isNativeRequest: (options, agent) => native.get(options) === agent })
  const roles = Object.fromEntries(Object.entries(researchNativeRoles).map(([role, { sessionId }]) => [role, { id: sessionId }]))
  function request(role, overrides = {}, owner = roles[role]) {
    const options = { ...researchNativeRoute, sessionId: owner.id, tools: [],
      messages: [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: researchNativeRoles[role].prompt }] }],
      signal: new AbortController().signal, ...overrides }
    native.set(options, owner)
    return options
  }
  return { adapter, cleanup, calls, roles, request, inventory, guard, created,
    emit: (role, value) => status({ agent: roles[role], status: value }) }
}

test('two distinct native invocations receive only one private projection and the validated handoff', async () => {
  const f = fixture()
  const reader = f.request('reader')
  await assert.rejects(collect(f.adapter.stream(reader)), denied)
  f.emit('reader', 'running')
  await assert.rejects(collect(f.adapter.stream({ ...reader })), denied)
  await assert.rejects(collect(f.adapter.stream(f.request('reader', {}, { ...f.roles.reader }))), denied)
  const text = chunks => chunks.find(chunk => chunk.type === 'block-end')?.block.text
  assert.equal(text(await collect(f.adapter.stream(reader))), 'no-trade')
  await assert.rejects(collect(f.adapter.stream(reader)), denied)
  f.emit('reader', 'idle')
  f.emit('reviewer', 'running')
  assert.equal(text(await collect(f.adapter.stream(f.request('reviewer')))), draft)
  f.emit('reviewer', 'idle')
  f.emit('reviewer', 'running')
  await assert.rejects(collect(f.adapter.stream(f.request('reviewer'))), denied)
  assert.deepEqual(f.calls.map(({ role, readerDecision, context: input }) => ({ role, readerDecision, input })), [
    { role: 'reader', readerDecision: null, input: context }, { role: 'reviewer', readerDecision: 'no-trade', input: context },
  ])
  assert(f.calls.every(({ context: input }) => input !== context && Object.isFrozen(input)))
})

test('knowledge expiry during SDK streaming ends the handoff without allowing a replay', async t => {
  let clock = 1999
  t.mock.method(Date,'now',()=>clock)
  const f = fixture(undefined, { ...context, rules:[{
    id:'K-00000000-0000-0000-0000-000000000001', version:1, effect:'deny', symbol:null,
    conditions:[{ key:'fixture', equals:true, maxAgeMs:100 }], expiresAt:2000,
  }] })
  f.emit('reader','running')
  const stream = f.adapter.stream(f.request('reader'))
  assert.equal((await stream.next()).value.type,'block-start')
  clock = 2000
  await assert.rejects(stream.next(),{code:'RESEARCH_SCOPE_CHANGED'})
  clock = 1999
  await assert.rejects(collect(f.adapter.stream(f.request('reader'))),denied)
  f.emit('reader','idle')
  f.emit('reviewer','running')
  await assert.rejects(collect(f.adapter.stream(f.request('reviewer'))),denied)
  assert.deepEqual(f.calls.map(c=>c.role),['reader'])
})

test('tool inventory, tool history, carried messages and wrong prompt source spend the attempt without calling transport', async () => {
  for (const mutate of [
    request => { request.tools.push({ name: 'unwanted' }) },
    request => { request.toolHistory = { tools: [], updates: [{}] } },
    request => { request.messages.unshift({ role: 'assistant', content: [{ type: 'text', text: 'old' }] }) },
    request => { request.messages[0].source.kind = 'schedule' },
    request => { request.messages[0].content.push({ type: 'image' }) },
  ]) {
    const f = fixture()
    f.emit('reader', 'running')
    const request = f.request('reader')
    mutate(request)
    await assert.rejects(collect(f.adapter.stream(request)), denied)
    await assert.rejects(collect(f.adapter.stream(f.request('reader'))), denied)
    f.emit('reader', 'idle')
    f.emit('reviewer', 'running')
    await assert.rejects(collect(f.adapter.stream(f.request('reviewer'))), denied)
    assert.equal(f.calls.length, 0)
  }
})

test('unload and idle revoke an in-flight role before it can emit output', async () => {
  for (const stop of [f => f.cleanup(), f => f.emit('reader', 'idle')]) {
    let finish
    const f = fixture(() => new Promise(resolve => { finish = resolve }))
    f.emit('reader', 'running')
    const pending = collect(f.adapter.stream(f.request('reader')))
    assert.equal(f.calls.length, 1)
    stop(f)
    assert(f.calls[0].signal.aborted)
    finish('no-trade')
    await assert.rejects(pending, denied)
    f.emit('reviewer', 'running')
    await assert.rejects(collect(f.adapter.stream(f.request('reviewer'))), denied)
    assert.equal(f.calls.length, 1)
  }
})

test('child denies extra model routes, unexpected Agents and root or scoped tools', async () => {
  for (const broken of [undefined, '', { length: 0 }]) {
    const f = fixture()
    f.inventory.scoped = broken
    assert.throws(() => f.created({agent:f.roles.reader}), denied)
    assert.equal(f.calls.length, 0)
  }
  for (const key of ['providers', 'root', 'scoped']) {
    const f = fixture()
    assert.equal(typeof f.guard(), 'string')
    await f.adapter.resolveModel(researchNativeRoute.provider, researchNativeRoute.model)
    f.inventory[key].push({ id: 'unexpected' })
    if (key === 'scoped') assert.throws(() => f.created({ agent: f.roles.reader }), denied)
    else await assert.rejects(f.adapter.resolveModel(researchNativeRoute.provider, researchNativeRoute.model), denied)
    f.inventory[key].pop()
    f.emit('reader', 'running')
    await assert.rejects(collect(f.adapter.stream(f.request('reader'))), denied)
    assert.equal(f.calls.length, 0)
  }
  const unexpected = fixture()
  assert.throws(() => unexpected.created({ agent: { id: 'other' } }), denied)
  const dynamic = fixture()
  dynamic.emit('reader', 'running')
  dynamic.inventory.scoped.push({ name: 'late' })
  await assert.rejects(collect(dynamic.adapter.stream(dynamic.request('reader'))), denied)
  assert.equal(dynamic.calls.length, 0)
})

test('reviewer cannot start first and an invalid reader response never authorizes a reviewer', async () => {
  const early = fixture()
  early.emit('reviewer', 'running')
  await assert.rejects(collect(early.adapter.stream(early.request('reviewer'))), denied)
  assert.equal(early.calls.length, 0)
  const f = fixture(() => 'submit')
  f.emit('reader', 'running')
  await assert.rejects(collect(f.adapter.stream(f.request('reader'))), { code: 'RESEARCH_MODEL_OUTPUT' })
  f.emit('reader', 'idle')
  f.emit('reviewer', 'running')
  await assert.rejects(collect(f.adapter.stream(f.request('reviewer'))), denied)
  assert.equal(f.calls.length, 1)
})
