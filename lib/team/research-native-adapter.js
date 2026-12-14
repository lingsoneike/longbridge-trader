import { checkResearchFreshness, normalizeResearchModelOutput, validateResearchModelContext } from './research-model-transport.js'

export const researchNativeRoute = Object.freeze({ provider: 'longbridge-isolated-research', model: 'research-v1' })
export const researchNativeRoles = Object.freeze({
  reader: Object.freeze({ sessionId: 'lb-research-reader', prompt: 'longbridge-research-v1:reader' }),
  reviewer: Object.freeze({ sessionId: 'lb-research-reviewer', prompt: 'longbridge-research-v1:reviewer' }),
})
const roleById = new Map(Object.entries(researchNativeRoles).map(([role, spec]) => [spec.sessionId, role]))
const denied = () => Object.assign(new Error('RESEARCH_NATIVE_DENIED'), { code: 'RESEARCH_NATIVE_DENIED' })
const empty = value => value === undefined || (Array.isArray(value) && value.length === 0)
export function emptyResearchInventory(tools, agent) {
  const entries = tools.getAll(agent)
  return Array.isArray(entries) && entries.length === 0
}

function hasOnlyPrompt(messages, prompt) {
  if (!Array.isArray(messages)) return false
  // The installed runtime injects its own context; it never reaches transport.
  const input = messages.filter(message => !(message?.role === 'user' && message.source?.kind === 'runtime-context') &&
    !(message?.role === 'system' && message.source?.kind === 'system-prompt'))
  return input.length === 1 && input[0].role === 'user' && input[0].source?.kind === 'user' &&
    Array.isArray(input[0].content) && input[0].content.length === 1 &&
    input[0].content[0]?.type === 'text' && input[0].content[0].text === prompt
}

// One run in one fresh Host. The projection and transport are private inputs
// from the trusted bootstrap, not read from Agent messages or runtime context.
// The caller must also fence the child SDK routes and verify committed turns.
export function bindResearchNativeAdapter(ctx, { context, transport, isNativeRequest }) {
  const projection = validateResearchModelContext(context)
  if (typeof transport?.complete !== 'function' || typeof isNativeRequest !== 'function' ||
      typeof ctx.tools?.guard !== 'function' || typeof ctx.tools.getAll !== 'function' ||
      typeof ctx.llm?.listProviders !== 'function') throw denied()
  const complete = transport.complete.bind(transport)
  let phase = 'reader', active = null, readerDecision = null
  const identities = new WeakSet()
  function dispose() {
    phase = 'closed'
    const current = active
    active = null
    current?.revocation.abort()
  }
  ctx.on('agent/status', ({ agent, status }) => {
    const role = roleById.get(agent?.id)
    if (!role) return
    if (status === 'idle' && active?.agent === agent) {
      const { done, revocation } = active
      phase = done && role === 'reader' ? 'reviewer' : 'closed'
      active = null
      revocation.abort()
    } else if (status === 'running') {
      if (active?.agent === agent && active.role === role) return
      if (active || phase !== role || identities.has(agent)) { dispose(); return }
      identities.add(agent)
      active = { agent, role, revocation: new AbortController(), spent: false, done: false }
    }
  })
  const { provider, model } = researchNativeRoute
  const checkInventory = agent => {
    try {
      const providers = ctx.llm.listProviders()
      if (Array.isArray(providers) && providers.length === 1 && providers[0].id === provider && emptyResearchInventory(ctx.tools) &&
          (!agent || emptyResearchInventory(ctx.tools, agent))) return
    } catch { /* Do not expose child registration details. */ }
    dispose()
    throw denied()
  }
  const checkRoute = (p, m) => { if (p !== provider || m !== model) throw denied() }
  ctx.on('agent/created', ({ agent }) => {
    if (!roleById.has(agent?.id)) { dispose(); throw denied() }
    checkInventory(agent)
  })
  ctx.tools.guard(() => 'Longbridge isolated research has no tool authority')
  const adapter = {
    providerInfo: id => ({ id, name: id }),
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    async resolveModel(p, m) {
      checkRoute(p, m)
      checkInventory()
      return { provider, id: model, name: model, context: { contextWindow: 8192 } }
    },
    async prepareCall(p, m) { return { model: await this.resolveModel(p, m), stream: this.stream.bind(this) } },
    async *stream(options) {
      checkRoute(options?.provider, options?.model)
      const grant = active
      if (!grant || grant.spent || options.sessionId !== grant.agent.id || !isNativeRequest(options, grant.agent)) throw denied()
      grant.spent = true // consume before validation or any awaited call
      const { role, revocation } = grant
      if (!empty(options.tools) || !empty(options.toolHistory?.tools) || !empty(options.toolHistory?.updates) ||
          !hasOnlyPrompt(options.messages, researchNativeRoles[role].prompt) || !(options.signal instanceof AbortSignal)) throw denied()
      const signal = AbortSignal.any([options.signal, revocation.signal])
      const check = () => {
        if (signal.aborted || active !== grant) throw denied()
        checkInventory(grant.agent)
        checkResearchFreshness(projection)
      }
      check()
      const result = await complete({ role, context: projection, readerDecision, signal })
      check()
      const text = normalizeResearchModelOutput(role, result, projection.symbols)
      yield { type: 'block-start', index: 0, blockType: 'text' }
      check()
      yield { type: 'text-delta', index: 0, text }
      check()
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      check()
      if (role === 'reader') readerDecision = text
      grant.done = true
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  ctx.effect(() => {
    const unregister = ctx.llm.registerAdapter([provider], adapter)
    return () => { dispose(); unregister() }
  })
}
