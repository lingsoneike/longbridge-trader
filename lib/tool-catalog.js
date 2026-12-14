// The tool surface is data, not prose buried in `apply()`.
//
// One place describes every tool: which group it belongs to, how risky it is,
// whether it mutates anything, and the one-line summary the docs render. The
// registration code, the README generator and the schema snapshot all read this
// table, so a new tool cannot be added without updating all three (the schema
// test fails otherwise).
//
// Groups:
//   market  read the market / account, no configuration changes
//   trade   the order path: propose -> review -> execute -> cancel
//   config  pools, pipelines, crews, allocation
//   intel   evidence, forecasts, calibration, outlook
//   admin   destructive or machine-local actions
//
// Risk:
//   none    reads only
//   local   writes local files / fills the local paper ledger, never a broker
//   orders  can reach a broker order endpoint (or cancel a broker order)

export const TOOL_GROUPS = Object.freeze(['market', 'trade', 'config', 'intel', 'admin'])

// Only these are offered when `toolExposure: 'read-only'`. `lb_quote` is not
// here on purpose: it can fill resting paper orders and mark positions, which is
// a local side effect. `lb_backtest` writes a run record, so it is not read-only
// either; `custom` exposure can still enable it.
export const READ_ONLY_TOOLS = Object.freeze([
  'lb_brief',
  'lb_observe',
  'lb_orders',
  'lb_outlook',
  'lb_performance',
  'lb_pools',
  'lb_positions',
  'lb_status',
])

export const TOOL_CATALOG = Object.freeze([
  {
    name: 'lb_allocate',
    group: 'config',
    risk: 'local',
    mutating: true,
    summary: 'set pool weights or written directives',
  },
  {
    name: 'lb_backtest',
    group: 'market',
    risk: 'local',
    mutating: true,
    summary: 'replay ma / rsi / breakout on CLI candles, log the run',
  },
  {
    name: 'lb_brief',
    group: 'market',
    risk: 'none',
    mutating: false,
    summary: 'compressed portfolio snapshot',
  },
  {
    name: 'lb_cancel_order',
    group: 'trade',
    risk: 'orders',
    mutating: true,
    summary: 'cancel one order',
  },
  {
    name: 'lb_corporate_action',
    group: 'admin',
    risk: 'local',
    mutating: true,
    summary: 'register a split or dividend on a paper position (paper only)',
  },
  {
    name: 'lb_crew',
    group: 'config',
    risk: 'local',
    mutating: true,
    summary: "open / list / rotate / close / remove a pipeline's agent team, print its brief",
  },
  {
    name: 'lb_evidence',
    group: 'intel',
    risk: 'local',
    mutating: true,
    summary: 'register / list / drop a source; scores it by domain and age; optional pipeline/crew attribution',
  },
  {
    name: 'lb_execute_ticket',
    group: 'trade',
    risk: 'orders',
    mutating: true,
    summary: 'execute an approved ticket, once',
  },
  {
    name: 'lb_forecast',
    group: 'intel',
    risk: 'local',
    mutating: true,
    summary: 'write a settleable prediction, or settle one; optional pipeline/crew attribution',
  },
  {
    name: 'lb_guard',
    group: 'trade',
    risk: 'local',
    mutating: true,
    summary: 'scan stop-loss / take-profit / time stops; apply closes them in paper',
  },
  {
    name: 'lb_learn',
    group: 'intel',
    risk: 'local',
    mutating: true,
    summary: 'inspect / evaluate / apply / revert the confidence model',
  },
  {
    name: 'lb_observe',
    group: 'market',
    risk: 'none',
    mutating: false,
    summary: 'read-only diagnostics, team status, trade prints, simulation reports and learning',
  },
  {
    name: 'lb_orders',
    group: 'market',
    risk: 'none',
    mutating: false,
    summary: 'today / history / one order',
  },
  {
    name: 'lb_outlook',
    group: 'intel',
    risk: 'none',
    mutating: false,
    summary: 'per-pool results, forecast hit rate, Brier, overconfidence audit',
  },
  {
    name: 'lb_paper_reset',
    group: 'admin',
    risk: 'local',
    mutating: true,
    summary: 'wipe the local paper ledger',
  },
  {
    name: 'lb_performance',
    group: 'market',
    risk: 'none',
    mutating: false,
    summary: 'per-pool fills, win rate, realized P/L, last N days',
  },
  {
    name: 'lb_pipeline',
    group: 'config',
    risk: 'local',
    mutating: true,
    summary: 'list / create / update / enable / disable / remove pipelines (money + direction)',
  },
  {
    name: 'lb_pools',
    group: 'config',
    risk: 'none',
    mutating: false,
    summary: 'pool weights, budgets, used/available per currency',
  },
  {
    name: 'lb_positions',
    group: 'market',
    risk: 'none',
    mutating: false,
    summary: 'positions + cash (paper ledger, the live account via the CLI, and shadow fills)',
  },
  {
    name: 'lb_propose',
    group: 'trade',
    risk: 'local',
    mutating: true,
    summary: 'create a trade proposal in a pipeline, with a thesis and a quote snapshot',
  },
  {
    name: 'lb_quote',
    group: 'market',
    risk: 'local',
    mutating: true,
    summary: 'batch quotes and optional candles; falls back to CLI / OpenAPI / public feed; may fill local resting orders',
  },
  {
    name: 'lb_rebalance',
    group: 'trade',
    risk: 'local',
    mutating: true,
    summary: 'plan drift against the pool weights; apply trims in paper',
  },
  {
    name: 'lb_review',
    group: 'trade',
    risk: 'local',
    mutating: true,
    summary: 'static, offline review; signs an approved ticket',
  },
  {
    name: 'lb_status',
    group: 'market',
    risk: 'none',
    mutating: false,
    summary: 'mode, credential source, limits, paper cash, the order flow',
  },
  {
    name: 'lb_vault_seal',
    group: 'admin',
    risk: 'local',
    mutating: true,
    summary: 'encrypt the plaintext credential file with DPAPI',
  },
])

export const CATALOG_BY_NAME = new Map(TOOL_CATALOG.map((entry) => [entry.name, entry]))

export const EXPOSURE_MODES = Object.freeze(['full', 'read-only', 'custom'])

/** True when `name` is a tool the plugin knows about. */
export function isKnownTool(name) {
  return CATALOG_BY_NAME.has(String(name || ''))
}

/**
 * Normalize the `toolsets` config into one boolean per group.
 * Anything not exactly `true` is disabled: a typo must not silently expose a
 * group the operator meant to keep off.
 */
export function normalizeToolsets(value) {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const out = {}
  for (const group of TOOL_GROUPS) out[group] = raw[group] === true
  return out
}

/**
 * The exposure matrix as data: for every preset (and every single-group custom
 * selection), the tool names it registers. `scripts/dump-matrix.mjs` writes it
 * to a snapshot so an accidental preset change needs an explicit refresh.
 */
export function toolMatrix() {
  const names = (exposure, toolsets, group) => {
    const visible = visibleToolNames(exposure, toolsets)
    return TOOL_CATALOG.filter((entry) => entry.group === group && visible.has(entry.name))
      .map((entry) => entry.name)
      .sort()
  }
  const presets = {
    full: Object.fromEntries(TOOL_GROUPS.map((group) => [group, names('full', {}, group)])),
    'read-only': Object.fromEntries(TOOL_GROUPS.map((group) => [group, names('read-only', {}, group)])),
  }
  presets.custom = Object.fromEntries(
    TOOL_GROUPS.map((group) => [group, names('custom', { [group]: true }, group)]),
  )
  return { groups: [...TOOL_GROUPS], presets }
}

/**
 * Resolve the exposure setting.
 *
 * An unrecognized value is a configuration mistake, not an invitation to expose
 * everything: it falls back to `read-only` and returns a warning so `lb_status`
 * can say so out loud.
 */
export function resolveToolExposure(value, toolsets) {
  const normalizedToolsets = normalizeToolsets(toolsets)
  if (value === undefined || value === null || value === '') {
    return { exposure: 'full', toolsets: normalizedToolsets, warning: null }
  }
  if (EXPOSURE_MODES.includes(value)) {
    if (value === 'custom' && !Object.values(normalizedToolsets).some(Boolean)) {
      return {
        exposure: 'custom',
        toolsets: normalizedToolsets,
        warning: 'toolExposure 是 custom，但 toolsets 没有启用任何分组：所有工具都不会注册。',
      }
    }
    return { exposure: value, toolsets: normalizedToolsets, warning: null }
  }
  return {
    exposure: 'read-only',
    toolsets: normalizedToolsets,
    warning: `toolExposure 配置值 ${JSON.stringify(value)} 无法识别，已按 read-only 处理；可选值：full / read-only / custom。`,
  }
}

/**
 * The paper-only gate, as a pure function so the wire-up cannot drift from the
 * test. `paperOnly` refuses every broker submit/cancel; local paper mode passes.
 */
export function paperOnlyRefusal({ paperOnly, mode, action = 'execute' } = {}) {
  if (!paperOnly || mode === 'paper') return null
  if (action === 'cancel') {
    return (
      `[PAPER_ONLY] 本安装已开启 paper-only，当前模式是 ${mode}；没有向券商发出撤单。` +
      '切回 paper 模式只能撤本地账本里的单；券商端的单请用券商 App 或其他渠道处理。'
    )
  }
  return (
    `[PAPER_ONLY] 本安装已开启 paper-only（config.paperOnly 或 LONGBRIDGE_TRADER_PAPER_ONLY=1），` +
    `当前模式是 ${mode}；这笔单没有提交，票据也没有被消耗。切回 paper 模式再执行。`
  )
}

/**
 * The names that should be registered for this exposure.
 * Hidden tools are simply not registered: the host reports an unknown tool, and
 * there is no half-alive stub that pretends to exist.
 */
export function visibleToolNames(exposure, toolsets) {
  if (exposure === 'read-only') return new Set(READ_ONLY_TOOLS)
  if (exposure === 'custom') {
    const enabled = normalizeToolsets(toolsets)
    return new Set(TOOL_CATALOG.filter((entry) => enabled[entry.group]).map((entry) => entry.name))
  }
  return new Set(TOOL_CATALOG.map((entry) => entry.name))
}
