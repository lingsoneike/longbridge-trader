import assert from 'node:assert/strict'
import test from 'node:test'
import { createResearchModelTransport, validateResearchModelContext } from '../../lib/team/research-model-transport.js'

const settings = { endpoint: 'https://model.invalid/v1/chat/completions', model: 'research/model-v1', apiKey: 'synthetic-model-only', timeoutMs: 5000 }
const context = () => ({ schema: 'longbridge-research-input-v1', symbols: ['700.HK', 'AAPL.US'], rules: [{
  id: 'K-00000000-0000-0000-0000-000000000001', version: 2, effect: 'deny', symbol: null,
  conditions: [{ key: 'marketFresh', equals: false, maxAgeMs: 60000 }], expiresAt: null,
}], factsAvailable: false, orderAuthority: false })
const draft = { symbol: '700.HK', thesis: '缺少核验该规则所需的事实。', confidence: 0.25 }
const args = (extra = {}) => ({ role: 'reader', context: context(), readerDecision: null, signal: new AbortController().signal, ...extra })
const result = (content, messageOverride = {}, choiceOverride = {}) => ({
  object: 'chat.completion', model: settings.model,
  choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content, ...messageOverride }, ...choiceOverride }],
})
const json = value => Response.json(value)

function expiring(at, withTape) {
  const input = context()
  input.rules.push({ ...input.rules[0], id:'K-00000000-0000-0000-0000-000000000002', expiresAt:at })
  if (!withTape) return input
  const fetchedAt = at - 1000
  return { ...input, schema:'longbridge-research-input-v2', symbols:['700.HK'], factsAvailable:true,
    tape:{ source:'longbridge-cli-trades', symbol:'700.HK', fetchedAt, validUntil:at+50000,
      ticks:[at-3000,at-2000].map(time=>({at:time,price:'80.10',volume:100,regular:true})) } }
}

for (const tape of [false,true]) {
  const at = Date.parse('2026-12-14T02:30:00Z')
  const expired = { code:'RESEARCH_SCOPE_CHANGED', message:'RESEARCH_SCOPE_CHANGED' }
  await test(`v${tape?2:1}: an expired rule stops the handoff without sending a reduced context`, async t => {
    let clock = at - 1, calls = 0
    t.mock.method(Date,'now',()=>clock)
    const input = expiring(at,tape)
    const transport = createResearchModelTransport(settings,{ fetchImpl:async () => {
      calls++
      return json(result(calls === 1 ? 'no-trade' : JSON.stringify(draft)))
    } })
    const readerDecision = await transport.complete(args({context:input}))
    clock = at
    await assert.rejects(transport.complete(args({context:input,role:'reviewer',readerDecision})),expired)
    assert.equal(calls,1)
    assert.throws(()=>validateResearchModelContext(input),expired)
    assert.equal(input.rules.length,2)
  })
  await test(`v${tape?2:1}: refuse late replies from either role even when evidence is fresh`, async t => {
    let clock, calls = 0
    t.mock.method(Date,'now',()=>clock)
    for (const role of ['reader','reviewer']) {
      clock = at - 1
      const transport = createResearchModelTransport(settings,{ fetchImpl:async () => {
        calls++
        clock = at
        return json(result(role === 'reader' ? 'no-trade' : JSON.stringify(draft)))
      } })
      await assert.rejects(transport.complete(args({ context:expiring(at,tape),role,
        readerDecision:role === 'reader' ? null : 'no-trade' })),expired)
    }
    assert.equal(calls,2)
  })
}

await test('only a detached structured projection and fixed instructions go to the pinned model', async () => {
  const requests = []
  const transport = createResearchModelTransport(settings, { fetchImpl: async (endpoint, req) => {
    requests.push({ endpoint, ...req, body: JSON.parse(req.body) })
    return json(result(requests.length === 1 ? 'no-trade' : JSON.stringify(draft)))
  } })
  const first = await transport.complete(args())
  assert.equal(first, 'no-trade')
  assert.deepEqual(JSON.parse(await transport.complete(args({ role: 'reviewer', readerDecision: first }))), draft)
  assert.equal(requests.length, 2)
  for (const [index, { endpoint, method, redirect, body, headers }] of requests.entries()) {
    assert.equal(endpoint, settings.endpoint)
    assert.equal(method, 'POST')
    assert.equal(redirect, 'error')
    assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'stream'])
    assert.equal(body.stream, false)
    assert.equal(body.model, settings.model)
    assert.equal(headers.authorization, 'Bearer synthetic-model-only')
    assert.deepEqual(body.messages.map(message => message.role), ['system', 'user'])
    assert.deepEqual(JSON.parse(body.messages[1].content), { context: context(), readerDecision: index ? first : null })
    assert.doesNotMatch(JSON.stringify(body), /PL000001|CR000001|broker-paper|fixture-secret|synthetic-model-only/)
  }
})

await test('scope and configuration outside the exact bounds are refused without calling the model', async () => {
  let calls = 0
  const deps = { fetchImpl: () => { calls++ } }
  for (const endpoint of ['http://model.invalid/v1/chat/completions', 'https://x@y.invalid/chat/completions',
    'https://model.invalid/chat/completions?token=1', 'https://model.invalid/chat/completions#',
    'https://MODEL.invalid/chat/completions', 'https://model.invalid/orders']) {
    assert.throws(() => createResearchModelTransport({ ...settings, endpoint }, deps), { code: 'RESEARCH_MODEL_CONFIG' })
  }
  for (const override of [{ apiKey: 'bad\r\nkey' }, { apiKey: 'bad\n' }, { fallback: 'another-provider' }, { timeoutMs: 30001 }]) {
    assert.throws(() => createResearchModelTransport({ ...settings, ...override }, deps), { code: 'RESEARCH_MODEL_CONFIG' })
  }
  const transport = createResearchModelTransport(settings, deps)
  const draftContext = context()
  const crafted = context()
  Object.defineProperty(crafted.rules[0], 'conditions', { get() { assert.fail('must not invoke getter') }, enumerable: true })
  for (const bad of [crafted, { ...draftContext, account: 'must-not-leak' }, { ...draftContext, factsAvailable: true },
    { ...draftContext, orderAuthority: true }, { ...draftContext, symbols: ['700.HK', '700.HK'] },
    { ...draftContext, rules: [draftContext.rules[0], draftContext.rules[0]] },
    { ...draftContext, rules: [{ ...draftContext.rules[0], symbol: '9988.HK' }] },
    { ...draftContext, rules: draftContext.rules.map(rule => ({ ...rule, notes: 'private' })) },
    { ...draftContext, symbols: [, '700.HK'] }, new Proxy(draftContext, { ownKeys() { assert.fail('proxy trap') } })]) {
    await assert.rejects(transport.complete(args({ context: bad })), { code: 'RESEARCH_MODEL_CONTEXT' })
  }
  await assert.rejects(transport.complete(args({ role: 'reviewer', readerDecision: 'allow-proposal' })), { code: 'RESEARCH_MODEL_INPUT' })
  await assert.rejects(transport.complete(args({ role: 'trader' })), { code: 'RESEARCH_MODEL_INPUT' })
  await assert.rejects(transport.complete(args({ pipeline: 'PL000001', team: 'CR000001', mode: 'broker-paper', brokerSecret: 'fixture-secret' })),
    { code: 'RESEARCH_MODEL_INPUT' })
  const detached = validateResearchModelContext(draftContext)
  assert.notEqual(detached.rules, draftContext.rules)
  assert(Object.isFrozen(detached.rules[0].conditions[0]))
  assert.equal(calls, 0)
})

await test('no malformed, trading, out-of-scope or multi-choice reply is accepted, and nothing retries', async () => {
  for (const [input, reply, code] of [
    [args(), result('allow-proposal'), 'RESEARCH_MODEL_OUTPUT'],
    [args(), result('no-trade', { tool_calls: [{ id: 'synthetic' }] }), 'RESEARCH_MODEL_RESPONSE'],
    [args(), result('no-trade', { function_call: {} }), 'RESEARCH_MODEL_RESPONSE'],
    [args(), result('no-trade', { refusal: 'declined' }), 'RESEARCH_MODEL_RESPONSE'],
    [args(), result('no-trade', {}, { finish_reason: 'length' }), 'RESEARCH_MODEL_RESPONSE'],
    [args(), { ...result('no-trade'), choices: Array(2).fill(result('no-trade').choices[0]) }, 'RESEARCH_MODEL_RESPONSE'],
    [args(), { ...result('no-trade'), model: 'different-model' }, 'RESEARCH_MODEL_RESPONSE'],
    ...[{ ...draft, price: 1 }, { ...draft, symbol: '9988.HK' }, { ...draft, confidence: 0.251 },
      { ...draft, thesis: 'invalid\nmultiline' }, { ...draft, thesis: '\ud800' }].map(value =>
      [args({ role: 'reviewer', readerDecision: 'no-trade' }), result(JSON.stringify(value)), 'RESEARCH_MODEL_OUTPUT']),
  ]) {
    let calls = 0
    const transport = createResearchModelTransport(settings, { fetchImpl: async () => { calls++; return json(reply) } })
    await assert.rejects(transport.complete(input), { code })
    assert.equal(calls, 1)
  }
})

await test('redirects, denied status, overlarge body and transport errors never expose provider data', async () => {
  const responseIn = [[() => { throw Error('secret mock provider error') }, 'RESEARCH_MODEL_TRANSPORT'],
    [() => new Response('private body', { status: 401 }), 'RESEARCH_MODEL_RESPONSE'],
    [() => new Response(null, { status: 307, headers: { location: 'https://other.invalid/' } }), 'RESEARCH_MODEL_RESPONSE'],
    [() => new Response('x', { headers: { 'content-type': 'application/json', 'content-length': '65537' } }), 'RESEARCH_MODEL_RESPONSE']]
  for (const [make, code] of responseIn) {
    let calls = 0
    const transport = createResearchModelTransport(settings, { fetchImpl: async () => { calls++; return make() } })
    await assert.rejects(transport.complete(args()), error => error.code === code && error.message === code)
    assert.equal(calls, 1)
  }
  let cancelled = false
  const streaming = createResearchModelTransport(settings, { fetchImpl: async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(65537)) }, cancel() { cancelled = true },
  }), { headers: { 'content-type': 'application/json' } }) })
  await assert.rejects(streaming.complete(args()), { code: 'RESEARCH_MODEL_RESPONSE' })
  assert.equal(cancelled, true)
})

await test('caller abort and timeout interrupt the only in-flight call without exposing the abort reason', async () => {
  let calls = 0
  const fetchImpl = async (_, { signal }) => {
    calls++
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  }
  const transport = createResearchModelTransport(settings, { fetchImpl })
  const before = AbortSignal.abort(Error('private'))
  await assert.rejects(transport.complete(args({ signal: before })), { code: 'RESEARCH_MODEL_ABORTED', message: 'RESEARCH_MODEL_ABORTED' })
  assert.equal(calls, 0)
  const control = new AbortController()
  const pending = transport.complete(args({ signal: control.signal }))
  control.abort(Error('private'))
  await assert.rejects(pending, { code: 'RESEARCH_MODEL_ABORTED', message: 'RESEARCH_MODEL_ABORTED' })
  const short = createResearchModelTransport({ ...settings, timeoutMs: 10 }, { fetchImpl })
  const keepAlive = setTimeout(() => {}, 1000)
  try { await assert.rejects(short.complete(args()), { code: 'RESEARCH_MODEL_ABORTED' }) } finally { clearTimeout(keepAlive) }
  assert.equal(calls, 2)
})

await test('aborting a response with no complete body cancels the held reader', async () => {
  const control = new AbortController()
  let enterRead
  const entered = new Promise(resolve => { enterRead = resolve })
  let cancelled = false
  const transport = createResearchModelTransport(settings, { fetchImpl: async () => new Response(new ReadableStream({
    pull() { enterRead(); return new Promise(() => {}) }, cancel() { cancelled = true },
  }), { headers: { 'content-type': 'application/json' } }) })
  const request = transport.complete(args({ signal: control.signal }))
  await entered
  control.abort()
  await assert.rejects(request, { code: 'RESEARCH_MODEL_ABORTED' })
  assert.equal(cancelled, true)
})
