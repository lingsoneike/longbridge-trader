// Default surface. Never put raw errors, order details, credentials or confirmation codes in chat.
define('pages/Home', ['core/locale', 'core/format'], ({ t }, { num }) => {
  const topics = {
    account: '账户', orders: '订单', proposals: '交易建议', pairing: 'Agent 授权', research: '研究结果',
    pilots: '模拟任务', pipelines: '交易计划', crews: '团队', knowledge: '知识库', settings: '设置', diagnostics: '运行检查',
  }
  const label = topic => t(`panel.home.${topic}`, topics[topic])
  const destinations = { account: 'workspace', diagnostics: 'trade', pipelines: 'pipelines', crews: 'crews', knowledge: 'knowledge', settings: 'settings' }
  const destination = topic => Object.hasOwn(topics, topic) ? destinations[topic] || 'workspace' : null
  const paths = {
    refresh: 'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
    chat: 'M4 20l1.1-4A8.4 8.4 0 0 1 3 10.5C3 6.4 7 3 12 3s9 3.4 9 7.5S17 18 12 18a11 11 0 0 1-3.5-.6L4 20ZM8 9h8m-8 3.5h5',
    alert: 'M12 8v5m0 3v.3M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
    next: 'M9 5l7 7-7 7', back: 'M20 12H4m7-7-7 7 7 7',
    wallet: 'M20 8V6a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h15v10H6a3 3 0 0 1-3-3V7m18 7h-5v2h5',
    menu: 'M4 12h.3M12 12h.3M20 12h.3', down: 'M5 9l7 7 7-7',
  }
  const icon = name => h('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: paths[name] }))
  const button = (className, props, ...children) => h('button', { type: 'button', className: `lbh-button ${className}`, ...props }, ...children)
  function requestFor(data) {
    const r = data.agentPanelRequest
    return r && r.mode === data.mode && typeof r.id === 'string' && r.id && typeof r.topic === 'string' && destination(r.topic)
      && Number.isSafeInteger(r.expiresAt) && r.expiresAt > Date.now() ? r : null
  }
  function modeName(data) {
    if (data.mode === 'paper') return t('panel.home.local', '本地模拟')
    if (data.mode === 'broker-paper') return data.brokerPaperReadOnly ? t('panel.home.read', '长桥模拟 · 只读') : t('panel.home.broker', '长桥模拟')
    if (data.mode === 'live') return t('panel.home.live', '实盘 · 真实资金')
    return t('panel.home.unknown', '账户模式未知')
  }
  function accountSummary(data) {
    const { cash = [], totals = [], positions = [], note } = data.account
    const amount = row => row.amount ?? row.cash
    const valid = row => typeof row?.currency === 'string' && /^[A-Z]{3}$/.test(row.currency)
    const money = cash.filter(row => valid(row) && Number.isFinite(amount(row))).map(row => ({ currency: row.currency, amount: amount(row) }))
    const priced = positions.length > 0 && !note && !data.exposure?.unpriced?.length &&
      positions.every(row => valid(row) && Number.isFinite(row.lastPrice) && row.lastPrice > 0 && Number.isFinite(row.unrealizedPnl))
    const gain = []
    if (priced) {
      for (const currency of new Set(positions.map(row => row.currency))) {
        const value = totals.find(row => row?.currency === currency)?.unrealizedPnl
        if (!Number.isFinite(value)) { gain.length = 0; break }
        gain.push({ currency, value })
      }
    }
    return { money, gain, missingPrice: data.mode === 'paper' && positions.length > 0 && !priced }
  }
  function Account({ data }) {
    const { money, gain, missingPrice } = accountSummary(data)
    const metric = (title, rows, value, signed) => h('div', { className: 'lbh-metric' },
      h('dt', null, title), rows.length ? rows.map((row, i) => h('dd', { key: i },
        h('span', null, row.currency), ' ', value(row) > 0 && signed ? '+' : '', num(value(row)))) : h('dd', null, '—'))
    return h('section', { className: 'lbh-card lbh-account' },
      h('h2', null, icon('wallet'), t('panel.home.balance', '账户概况')),
      h('dl', null, metric(t('panel.home.cash', '现金余额'), money, row => row.amount),
        gain.length ? metric(t('panel.home.gain', '持有期间盈亏'), gain, row => row.value, true) : null),
      missingPrice ? h('p', null, t('panel.home.noprice', '暂时查不到最新价格，不显示盈亏。')) : null)
  }
  function loadError(error) {
    if (error?.code === 'AUTH_UNAVAILABLE') return t('panel.home.authDown', '暂时无法验证面板身份。请完全退出并重新打开 DSH，再试一次。')
    if (error?.status === 401 || error?.status === 403) return t('panel.home.denied', '当前页面无权读取账户。请从 DSH 内重新打开长桥助手。')
    if (error?.code === 'REQUEST_TIMEOUT') return t('panel.home.timeout', '读取账户超时，请检查连接后重试。')
    return t('panel.home.error', '读取账户失败，请稍后刷新。')
  }
  function Home({ data, loading, reason, onRefresh, onChat }) {
    const [failed, setFailed] = React.useState(false)
    const talk = button('', { onClick: async () => { try { await onChat() } catch { setFailed(true) } } }, t('panel.home.chat', '和 Agent 对话'))
    const failure = failed ? h('p', { role: 'alert' }, t('panel.home.failed', '无法打开对话，请从侧边栏进入会话。')) : null
    const title = h('h1', null, t('panel.home.title', '长桥助手'))
    if (!data) return h('div', { className: 'lbh' }, title,
      h('section', { className: 'lbh-card lbh-account' },
        loading ? h('p', { role: 'status' }, t('panel.home.loading', '正在读取账户…'))
          : h('p', { role: 'alert' }, reason || loadError()),
        h('div', { className: 'lbh-actions' }, button('lbh-primary', { disabled: loading, onClick: onRefresh }, t('panel.home.retry', '重新读取')), talk), failure))
    return null
  }
  const Back = ({ onClick, disabled, text }) => button('lbh-back', { onClick, disabled }, icon('back'), text || t('panel.home.back', '返回首页'))
  function checkAccountDraft() {
    return { whenDraftExists: 'keep', prompt: t('panel.home.prompt', '请先用 lb_status 确认长桥当前账户和权限，只读检查余额、订单和风险提醒。用日常语言说说哪些事需要我决定。不要下单、修改设置或重试结果不明的操作。') }
  }
  return { Home, Account, Back, requestFor, destination, label, modeName, accountSummary, checkAccountDraft, loadError }
})
