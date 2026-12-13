import { randomUUID } from 'node:crypto'

const TTL_MS = 5 * 60_000
// Discovery only: point to real, separately registered operations, never proxy
// their arguments or treat registration as proof of the caller's permissions.
const ROUTES = Object.freeze({
  account: ['lb_status', 'lb_brief', 'lb_positions', 'lb_performance'],
  orders: ['lb_orders', 'lb_cancel_order', 'lb_agent_paper_request_cancel', 'lb_agent_paper_execute_cancel', 'lb_agent_paper_request_replace', 'lb_agent_paper_execute_replace'],
  proposals: ['lb_propose', 'lb_review', 'lb_execute_ticket', 'lb_agent_paper_propose', 'lb_agent_paper_review', 'lb_agent_paper_preflight', 'lb_agent_paper_request_submit', 'lb_agent_paper_execute_submit'],
  pairing: ['lb_agent_paper_pairing', 'lb_agent_paper_scope'],
  research: ['lb_evidence', 'lb_forecast', 'lb_backtest', 'lb_quote', 'lb_outlook', 'lb_agent_paper_evidence_add', 'lb_agent_paper_quote_health'],
  pilots: ['lb_learn', 'lb_observe'],
  pipelines: ['lb_pipeline', 'lb_agent_paper_scope', 'lb_agent_paper_request_management'],
  crews: ['lb_crew', 'lb_agent_paper_scope', 'lb_agent_paper_request_management'],
  knowledge: ['lb_knowledge_send_for_review', 'lb_agent_paper_knowledge'],
  settings: ['lb_pools', 'lb_allocate'],
  diagnostics: ['lb_observe', 'lb_guard', 'lb_rebalance'],
})
const TOPICS = Object.freeze(Object.keys(ROUTES))

// A single hint for the shared Web panel. No action dispatcher, account access,
// operator credentials, persistence or acknowledgement channel belongs here.
export function createAgentPanelHandoff({ scope, output }) {
  let pending = null
  let timer
  let disposed = false

  function clear() {
    clearTimeout(timer)
    timer = undefined
    pending = null
  }

  function snapshot() {
    if (!pending) return null
    const { mode, epoch } = scope()
    const now = Date.now()
    if (pending.epoch !== epoch || pending.request.mode !== mode ||
        now >= pending.request.expiresAt || now < pending.request.expiresAt - TTL_MS) {
      clear()
      return null
    }
    return { ...pending.request }
  }

  // Native Cordis ToolDefinition: keep the closed object schema intact and do
  // not send transient navigation requests to the trading tool's disk ledger.
  const definition = {
    name: 'lb_panel_request',
    description: '请用户在长桥面板查看指定功能。优先使用已有且获准的专用工具。仅显示最新一条导航提示（5 分钟），不执行操作、不确认或授权。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['topic'],
      properties: {
        topic: {
          type: 'string', enum: [...TOPICS],
          description: 'account 账户持仓与资金，orders 委托，proposals 交易提案与复核，pairing Agent 配对与权限，research 研究与证据，pilots 试点与周期，pipelines 管线，crews 团队，knowledge 知识，settings 模式与设置，diagnostics 诊断与巡检。',
        },
      },
    },
    output,
    async execute(input, context) {
      if (disposed || context?.signal?.aborted) throw new Error('[CANCELLED] 面板请求已取消。')
      const topic = input && typeof input === 'object' && !Array.isArray(input) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(input)) && Reflect.ownKeys(input).length === 1
        ? Object.getOwnPropertyDescriptor(input, 'topic')?.value : undefined
      if (!TOPICS.includes(topic)) throw new Error('[PANEL_TOPIC] 请仅提供一个有效的 topic。')
      const { mode, epoch } = scope()
      const request = { id: randomUUID(), mode, topic, expiresAt: Date.now() + TTL_MS }
      clear()
      pending = { request, epoch }
      timer = setTimeout(clear, TTL_MS)
      timer.unref()
      return `已在长桥面板留下 ${topic} 导航提示，请用户在 5 分钟内打开或刷新面板查看。未执行任何操作，也未获得授权。`
    },
  }

  function forTools(registered) {
    const names = new Set(registered.map(tool => tool.name))
    const routes = TOPICS.flatMap(topic => {
      const enabled = ROUTES[topic].filter(name => names.has(name))
      return enabled.length ? [`${topic}: ${enabled.join(', ')}`] : []
    })
    return { ...definition, description: [definition.description,
      '以下是插件已注册的相关专用工具，不代表当前会话已获授权。先核对账户和权限；仅本人能确认的操作请用户在面板完成。',
      ...routes].join('\n') }
  }

  return { definition, forTools, snapshot, clear, dispose() { disposed = true; clear() } }
}
