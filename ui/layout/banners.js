// banners — 状态提示区。
// 账户说明在页头；只有需要注意的状态（额度告警、实盘缺凭证、请求失败）才单独显示横幅。
define('layout/banners', ['core/locale'], (locale) => {
  const { t } = locale

  function StatusBanners({ live, credentials, error, quotaFull, quotaHot, quotaText }) {
    const banners = []

    if (error) {
      banners.push(h('div', { key: 'error', className: 'lbt-banner lbt-error', role: 'alert' }, error))
    }
    if (live && !credentials) {
      banners.push(h('div', { key: 'nocred', className: 'lbt-banner lbt-warn', role: 'status' },
        '实盘模式下没有 OpenAPI 凭证：下单、撤单会被拦下；页面里的账户和行情仍然走长桥 CLI 只读。'))
    }
    if (quotaFull) {
      banners.push(h('div', { key: 'quota-full', className: 'lbt-banner lbt-error', role: 'status' },
        `${t('panel.quota.full', '今日下单额度已用满')}（${quotaText}）：达到上限的币种，新提案会被 [DAILY_DECISION_LIMIT] 拒掉。`))
    } else if (quotaHot) {
      banners.push(h('div', { key: 'quota-hot', className: 'lbt-banner lbt-warn', role: 'status' },
        `${t('panel.quota.hot', '今日额度已接近上限')}：再下单容易撞闸门。`))
    }
    if (banners.length === 0) return null
    return h('div', { className: 'lbt-banners' }, banners)
  }

  function EnvLine({ live, brokerPaper, brokerPaperReadOnly, brokerPaperOperator, credentials }) {
    if (live) {
      return h('p', { className: 'lbt-envline' },
        credentials ? '订单发送至真实券商账户，仍需票据审核与确认。' : '当前只读，不会发送券商订单。')
    }
    if (brokerPaper && brokerPaperReadOnly) return h('p', { className: 'lbt-envline' },
      '长桥模拟盘只读：仅查看资产、持仓和委托，不支持下单、撤单或自动交易。')
    if (brokerPaper && brokerPaperOperator) return h('p', { className: 'lbt-envline' },
      '由长桥模拟账户撮合，不动用真实资金。人工限价委托请进入工作区；实盘已锁定。')
    if (brokerPaper) {
      return h('p', { className: 'lbt-envline' },
        '由长桥模拟账户撮合，不动用真实资金。面板仅可撤销本插件提交的订单，完整委托见 ',
        h('code', null, 'lb_orders'),
        '。')
    }
    return h('p', { className: 'lbt-envline' }, '交易只记入插件本地账本，无需券商凭证；本地风控额度仍然生效。')
  }

  return { StatusBanners, EnvLine }
})
