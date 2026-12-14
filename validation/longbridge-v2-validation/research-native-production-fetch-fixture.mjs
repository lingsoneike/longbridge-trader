import assert from 'node:assert/strict'

export const name = 'longbridge-research-native-production-fetch-fixture'
export const inject = ['llm', 'tools']

// Synthetic data for this validation only. The endpoint cannot name a real service.
export const offlineConfig = Object.freeze({ endpoint: 'https://no-network.invalid/v1/chat/completions',
  model: 'offline-model', apiKey: 'offline-only-no-secret', timeoutMs: 2000 })
export const fixtureContext = { schema: 'longbridge-research-input-v1', symbols: ['700.HK'],
  rules: [{ id: 'K-00000000-0000-4000-8000-000000000001', version: 2, symbol: '700.HK', effect: 'deny',
    conditions: [{ key: 'fixture', equals: true, maxAgeMs: 120000 }], expiresAt: null }],
  factsAvailable: false, orderAuthority: false }
export const draft = Object.freeze({ symbol: '700.HK', thesis: 'Native offline bridge lacks market evidence.', confidence: 0.2 })

export async function apply(ctx) {
  const { setupResearchNativeSdk } = await import('../longbridge-trader/lib/team/research-native-sdk-setup.js')
  let calls = 0
  await setupResearchNativeSdk(ctx, {
    async fetchImpl(url, options) {
      const call = ++calls
      assert(call <= 2, 'Unexpected model retry or extra turn')
      const { endpoint, model, apiKey } = offlineConfig
      assert.equal(url, endpoint)
      assert.equal(options.method, 'POST')
      assert.equal(options.redirect, 'error')
      assert.deepEqual(options.headers, { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'application/json' })
      const request = JSON.parse(options.body)
      assert.deepEqual(Object.keys(request).sort(), ['max_tokens', 'messages', 'model', 'stream'])
      assert.equal(request.model, model)
      assert.equal(request.stream, false)
      assert.equal(request.max_tokens, call === 1 ? 24 : 768)
      assert.deepEqual(request.messages.map(message => message.role), ['system', 'user'])
      const body = JSON.parse(request.messages[1].content)
      const id = body.context.rules[0].id
      assert.match(id, /^K-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u)
      const context = { ...fixtureContext, rules: [{ ...fixtureContext.rules[0], id }] }
      if (body.context.tape) {
        const { fetchedAt } = body.context.tape
        assert.ok(fetchedAt <= Date.now() && Date.now() - fetchedAt < 58000)
        assert.match(request.messages[0].content,/only two historical HKD trade prints/)
        const second = Math.floor(fetchedAt/1000)*1000
        Object.assign(context,{ schema:'longbridge-research-input-v2', factsAvailable:true,
          tape:{ source:'longbridge-cli-trades',symbol:'700.HK',fetchedAt,validUntil:second+58000,
            ticks:[second-2000,second-1000].map(at=>({at,price:'10.500',volume:100,regular:true})) } })
      }
      assert.deepEqual(body, {
        context,
        readerDecision: call === 1 ? null : 'insufficient-data',
      })
      const content = call === 1 ? 'insufficient-data' : JSON.stringify(draft)
      return new Response(JSON.stringify({ object: 'chat.completion', model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] }), {
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  assert.equal(calls, 0, 'SDK bootstrap must not start transport')
}
