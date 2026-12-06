// constants — core/constants
define('core/constants', [], () => {
  const PANEL_ID = 'longbridge-trader'
  const BASE = '/api/longbridge-trader'
  const POLL_MS = 15000
  const POOL_LABEL = { short: '短线池', long: '长线池', unassigned: '未分配' }
  const STATUS_LABEL = { proposed: '待审核', approved: '已批准', rejected: '已驳回', used: '已执行', expired: '已过期', tampered: '被篡改' }
  const STATUS_TONE = { proposed: 'warn', approved: 'ok', rejected: 'neutral', used: 'neutral', expired: 'neutral', tampered: 'danger' }
  const TICKET_ORDER = { approved: 0, proposed: 1, rejected: 2, tampered: 3, used: 4, expired: 5 }
  const GUARD_LABEL = { stop_loss: '止损', take_profit: '止盈', max_hold: '到期' }
  const CREW_ROLE_LABEL = { research: '方向研究员', trader: '交易员', reviewer: '风控审核', runner: '执行与巡检' }
  const VIEWS = [
    ['trade', 'panel.view.trade', '交易总览'],
    ['workspace', 'panel.view.workspace', '工作区'],
    ['knowledge', 'panel.view.knowledge', '知识库'],
    ['pipelines', 'panel.view.pipelines', '管线管理'],
    ['crews', 'panel.view.crews', '团队管理'],
    ['settings', 'panel.view.settings', '设置'],
  ]


  const KIND_LABEL = { equity: '股票', bond: '债券', etf: 'ETF', index: '指数', crypto: '加密', fund: '基金', mixed: '混合' }
  const RISK_LABEL = { low: '低风险', medium: '中风险', high: '高风险' }
  // A pipeline is created with money + direction only; currency picks the market set.
  const CURRENCIES = ['HKD', 'USD', 'CNH']
  const DEFAULT_CAPS = { maxNotional: 60000, maxOrderNotional: 20000, maxDailyOrders: 3, maxDailyNotional: 40000, maxPositions: 5 }
  const CAP_FIELDS = [
    ['maxNotional', '总额度'],
    ['maxOrderNotional', '单笔上限'],
    ['maxDailyOrders', '每日笔数'],
    ['maxDailyNotional', '每日名义'],
    ['maxPositions', '持仓数'],
  ]


  const TEAM_DRAFT_PREVIEW = 'team-pilot-draft-preview'
  const TEAM_DRAFT_SAVE = 'team-pilot-draft-save'
  const canDraftPilot = data => data?.mode === 'paper' && data.teamPaperOperator === true
  const canOperateBrokerPaper = data => data?.mode === 'broker-paper' && data.brokerPaperOperator === true && data.brokerPaperReadOnly !== true

  return { PANEL_ID, BASE, POLL_MS, POOL_LABEL, STATUS_LABEL, STATUS_TONE, TICKET_ORDER, GUARD_LABEL, CREW_ROLE_LABEL, VIEWS, KIND_LABEL, RISK_LABEL, CURRENCIES, DEFAULT_CAPS, CAP_FIELDS, TEAM_DRAFT_PREVIEW, TEAM_DRAFT_SAVE, canDraftPilot, canOperateBrokerPaper }
})
