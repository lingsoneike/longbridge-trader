export function createAgentPaperPairingTool({ bindings, scopeIsAvailable, epoch, paperCredentials }) {
  return {
    name: 'lb_agent_paper_pairing',
    description: 'Request read-only pairing to a broker simulation pipeline. This does not grant permissions or place orders; an operator must select the pipeline in the panel.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, context) {
      if (!args || typeof args !== 'object' || Array.isArray(args) || Reflect.ownKeys(args).length) throw new Error('[BAD_ARGS] 此工具不接收参数。')
      if (!scopeIsAvailable()) throw new Error('[PAPER_PAIRING_UNAVAILABLE] 当前模式不可申请配对。')
      const start = epoch()
      const actor = context?.agent
      if (!actor) throw new Error('[AGENT_PAIRING_UNAVAILABLE] 无有效运行身份。')
      const resolved = await paperCredentials()
      if (!resolved?.creds || !scopeIsAvailable() || epoch() !== start || context.agent !== actor || context.signal?.aborted) {
        throw new Error('[PAPER_PAIRING_UNAVAILABLE] 模拟账户不可用或已变化，请核实后重新申请。')
      }
      const id = bindings.request(actor, start)
      if (!id) throw new Error('[AGENT_PAIRING_UNAVAILABLE] 无有效运行身份或配对队列已满。')
      return JSON.stringify({ requestId: id, status: 'awaiting-operator', grantsPermissions: false })
    },
  }
}
