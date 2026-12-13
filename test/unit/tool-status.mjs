import { suite } from './_harness.mjs'
import assert from 'node:assert/strict'
import { createStatusTool } from '../../lib/tools/status.js'

const s = suite('tools/status')
const settings = {
  toolExposure: 'full',
  toolExposureWarning: null,
  watchdog: { protections: { stoploss: { enabled: false } } },
  reconcileUnknownThreshold: 0,
  maxDailyOrders: 10,
  maxOrderNotional: null,
  maxDailyNotional: null,
  allowedMarkets: ['HK', 'US'],
  allowOffHoursOrders: false,
  slippageBps: 5,
  orderTtlMs: 8 * 3600000,
  minConfidence: 0.65,
  targetConfidence: 0.9,
  useCli: true,
  cliPath: null,
  publicQuotes: true,
}

function make(overrides = {}) {
  const base = {
    credentials: async () => ({ creds: null, missing: ['缺少 App Key'], source: null }),
    tokenAudience: () => null,
    cliReady: () => false,
    currentState: () => ({ id: 'paper', label: '插件模拟盘' }),
    settings,
    TOOL_CATALOG: new Array(25).fill({}),
    visibleTools: new Set(['lb_status']),
    hiddenToolCount: 24,
    paperOnly: false,
    protectionSnapshot: () => ({ active: [] }),
    protectionRules: () => [],
    protectionStatus: () => '当前没有解锁中的保护',
    reconcile: () => overrides.reconcileGateState || { checked: false, unknown: 0, revision: 0, source: null, at: null, lastError: null },
    orphanLiveIntents: () => [],
    persisted: { liveOrders: [] },
    listTickets: () => [],
    exportTickets: () => [],
    paper: {
      state: { cash: { HKD: 1000 }, orders: [] },
      initialCash: 1000,
      positions: () => [],
      file: '/tmp/paper.json',
      recovered: null,
    },
    auditLedger: { summary: () => ({ calls: 3, errors: 0, slow: 0, recent: [{ tool: 'lb_status', ok: true, ms: 4 }] }) },
    stateNotes: [],
    pipelinesOf: () => [],
    pipelines: [],
    crews: { items: [] },
    pools: { weights: { short: 0.4, long: 0.6 } },
    forecastStats: () => ({ total: 0, settled: 0 }),
    forecastsState: {},
    evidenceState: { items: [] },
    currentModel: () => ({ label: 'evidence-v1', generation: 0, source: 'default' }),
    learning: { samples: [] },
    MIN_SAMPLES: 20,
    marketOf: () => 'HK',
    tradingDayKey: () => '2026-11-30',
    usageLine: () => '0 笔',
    dailyUsage: () => ({}),
    stateFile: '/tmp/state.json',
    limitLine: () => '未设置',
    normalizeMarket: (m) => m,
    sessionState: () => ({ open: true, date: '2026-11-30', time: '10:00' }),
    auditFile: '/tmp/audit.jsonl',
    auditHealth: () => null,
    money: (v) => Number(v || 0).toFixed(2),
    describeCashCheck: () => '现金对账：一致',
    cashCheck: () => ({ ok: true, byCurrency: [] }),
    ...overrides,
  }
  return createStatusTool(base)
}

s.test('paper status covers limits, exposure, gate, credentials and ledger', async () => {
  const text = await make()('paper')
  assert.match(text, /模式：插件模拟盘（paper）/)
  assert.match(text, /插件模拟盘限额生效/)
  assert.match(text, /工具暴露：full（已注册 1\/25 个工具，隐藏 24 个）；paperOnly 未开启/)
  assert.match(text, /对账闸：本次进程尚未对账/)
  assert.match(text, /保护策略：全部关闭（watchdog\.protections）；当前没有解锁中的保护/)
  assert.match(text, /凭证：未配置（缺少 App Key）/)
  assert.match(text, /CLI：没找到 longbridge 可执行文件/)
  assert.match(text, /票据 0 张（今日新提案 0 张）/)
  assert.match(text, /现金对账：一致/)
  assert.match(text, /【?调用审计|调用审计：本次进程 3 次调用/)
  assert.match(text, /模拟盘现金：HKD 1000\.00/)
  assert.match(text, /下一步：装好 longbridge CLI 并登录/)
})

s.test('live mode with a paper token warns that execution will be refused', async () => {
  const text = await make({
    currentState: () => ({ id: 'live', label: '实盘' }),
    credentials: async () => ({ creds: { token: 't' }, source: 'vault(DPAPI)' }),
    tokenAudience: () => ({ kind: 'paper' }),
    cliReady: () => true,
  })('live')
  assert.match(text, /实盘风控限额全部生效/)
  assert.match(text, /凭证存储：DPAPI 加密保险箱/)
  assert.match(text, /凭证类型：模拟盘 token/)
  assert.match(text, /当前是实盘模式，但 OpenAPI 凭证是模拟盘 token/)
  assert.match(text, /实盘下单必须带确认码/)
})

s.test('a broken vault is called out instead of claiming encryption', async () => {
  const text = await make({
    credentials: async () => ({ creds: { token: 't' }, source: 'env', vaultBroken: true, vaultError: 'DPAPI 解密失败' }),
    tokenAudience: () => ({ kind: 'live' }),
  })('live')
  assert.match(text, /保险箱损坏：DPAPI 解密失败/)
  assert.match(text, /在修好之前不要把「已加密」当真/)
})

s.test('broker-paper says limits are skipped and does not show the paper cash', async () => {
  const text = await make({ currentState: () => ({ id: 'broker-paper', label: '长桥模拟盘' }) })('broker-paper')
  assert.match(text, /长桥模拟盘不限额/)
  assert.match(text, /模拟盘不限额：单笔\/每日\/池\/管线\/持仓数限制已关闭/)
  assert.doesNotMatch(text, /模拟盘现金：/)
})

s.test('audit write failures and state notes are surfaced', async () => {
  const text = await make({
    auditHealth: () => ({ failures: 2, lastError: { path: '/tmp/audit.jsonl', message: 'EACCES' } }),
    stateNotes: ['有 1 条保护锁已过期或格式不完整，已忽略。'],
  })('paper')
  assert.match(text, /最近写入失败 2 次/)
  assert.match(text, /EACCES/)
  assert.match(text, /状态提示：有 1 条保护锁已过期/)
})

s.test('status rejects even a switch back to the original venue during a credential check', async () => {
  let epoch = 0
  const status = make({ epoch: () => epoch, brokerPaperReadiness: async () => { epoch += 2; return 'paper' } })
  await assert.rejects(() => status('paper'), /账户模式已切换/)
})

s.run()
