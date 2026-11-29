// banners — 状态提示区。
// 以前四种模式说明各占一条横幅，首次进来正文被推到很下面；现在常驻的
// 「这是什么账户」收成一行环境条，只有真需要行动（额度用满、实盘缺凭证、
// 请求失败）才升级成横幅。
define('layout/banners', ['core/locale'], (locale) => {
  const { t } = locale

  function StatusBanners({ mode, live, brokerPaper, credentials, error, quotaFull, quotaHot, quotaText }) {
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

  /** 常驻的一行环境说明，不占横幅位置。 */
  function EnvLine({ mode, live, brokerPaper, credentials }) {
    if (live) {
      return h('p', { className: `lbt-envline lbt-envline-live${credentials ? '' : ' lbt-envline-warn'}` },
        credentials ? '实盘模式：显示真实券商账户，下单仍要过票据审核与确认。' : '实盘模式（无凭证）：只读展示，下单会被拦下。')
    }
    if (brokerPaper) {
      return h('p', { className: 'lbt-envline' },
        '长桥模拟盘：订单提交到长桥 paper 账户，不碰真实资金；插件不限额，券商侧仍按模拟账户规则撮合。面板只撤本插件提交的单，完整委托用 ',
        h('code', null, 'lb_orders'),
        '。')
    }
    return h('p', { className: 'lbt-envline' },
      '插件模拟盘：单笔 / 每日 / 池 / 管线 / 持仓数限额生效；测试时可点「刷新额度」清零当日计数。')
  }

  return { StatusBanners, EnvLine }
})
