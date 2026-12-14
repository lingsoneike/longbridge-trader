import assert from 'node:assert/strict'
import { join, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bindResearchNativeAdapter, researchNativeRoles } from './longbridge-trader/lib/team/research-native-adapter.js'
import { createResearchModelTransport } from './longbridge-trader/lib/team/research-model-transport.js'

export const name = 'longbridge-research-native-offline'
export const inject = ['llm', 'tools']
const install = process.env.LB_RESEARCH_OFFLINE_INSTALL
const sdkHome = process.env.DSH_HOME ?? ''
const directFixture = /[\\/]lb-native-adapter-test-[^\\/]+$/.test(sdkHome)
const windowsFixture = process.platform === 'win32' && isAbsolute(sdkHome) && sdkHome === process.cwd() &&
  /[\\/]lb-windows-native-fixture-[A-Za-z0-9]{6}[\\/]homes[\\/]lb-run-[0-9a-f]{32}$/.test(sdkHome)
if (!isAbsolute(install ?? '') || (!directFixture && !windowsFixture)) throw Error('Offline test only')
const { isAgentLoopRequest } = await import(pathToFileURL(join(install, '..', 'dsh-llm', 'lib', 'index.js')).href)
assert.equal(typeof isAgentLoopRequest, 'function')

export const offlineModelConfig = Object.freeze({ endpoint: 'https://no-network.invalid/v1/chat/completions',
  model: 'offline-model', apiKey: 'offline-only-no-secret', timeoutMs: 2000 })

export function bindOfflineNative(ctx, context, config) {
  assert.deepEqual(config, offlineModelConfig)
  const { endpoint, model, apiKey } = config
  let attempts = 0
  const transport = createResearchModelTransport(config, {
    async fetchImpl(url, options) {
      const call = ++attempts
      assert(call <= 2)
      assert.equal(url, endpoint)
      assert.equal(options.headers.authorization, `Bearer ${apiKey}`)
      const request = JSON.parse(options.body)
      assert.deepEqual(Object.keys(request).sort(), ['max_tokens', 'messages', 'model', 'stream'])
      assert.equal(request.model, model)
      assert.deepEqual(request.messages.map(message => message.role), ['system', 'user'])
      assert.deepEqual(JSON.parse(request.messages[1].content), { context, readerDecision: call === 1 ? null : 'insufficient-data' })
      const content = call === 1 ? 'insufficient-data' : JSON.stringify({ symbol: '700.HK', thesis: 'Native offline bridge lacks market evidence.', confidence: 0.2 })
      return new Response(JSON.stringify({ object: 'chat.completion', model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] }), {
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  bindResearchNativeAdapter(ctx, { context, transport, isNativeRequest: (options, agent) => {
    assert(Object.values(researchNativeRoles).some(spec => spec.sessionId === agent.id))
    return isAgentLoopRequest(options) && options.purpose === undefined && Object.isFrozen(options)
  } })
}

export function apply(ctx) {
  bindOfflineNative(ctx, { schema: 'longbridge-research-input-v1', symbols: ['700.HK'], rules: [], factsAvailable: false, orderAuthority: false }, offlineModelConfig)
}
