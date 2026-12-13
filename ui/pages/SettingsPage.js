// SettingsPage — pages/SettingsPage
define('pages/SettingsPage', ['core/locale', 'core/format', 'core/constants', 'components/primitives', 'components/ActionList'], ({ t }, format, { POOL_LABEL }, { Field }, { Expander, Line }) => {
  const { num, percent, pct, parseSymbols, timeText, dailyQuota, driftRatio } = format
  const entry = (label, value) => h('div', null, h('dt', null, label), h('dd', null, value))
  function ttlText(ms, fallbackMinutes) {
    const value = Number(ms)
    const minutes = t('panel.options.minutes', '分钟')
    if (!Number.isFinite(value) || value <= 0) return `${fallbackMinutes} ${minutes}`
    if (value >= 60_000) return `${Math.round(value / 60_000)} ${minutes}`
    return `${Math.round(value / 1000)} ${t('panel.options.seconds', '秒')}`
  }

  function SettingsPage({ data, modePicker, environment, refresh, reset, busy, stale, poolBusy, onAdvice, onAllocate, onGoPipelines, onSaveCaps }) {
    const pools = data.pools || {}
    const limits = data.limits || {}
    // Snapshots from older hosts only expose limits; prefer settings when present.
    const settings = { ...limits, ...(data.settings || {}) }
    const weights = pools.weights || { short: 0.5, long: 0.5 }
    const bounds = pools.bounds || { min: 0.05, max: 0.95, step: 0.2, perDay: 1 }
    const directives = pools.directives || {}
    const currentShort = Math.round((Number(weights.short) || 0.5) * 100)
    const minPct = Math.round((bounds.min || 0.05) * 100)
    const maxPct = Math.round((bounds.max || 0.95) * 100)
    const stepPct = Math.round((bounds.step || 0.2) * 100)
    const perDay = bounds.perDay || 1
    const usedToday = pools.changesToday || 0
    const minConfidence = Math.min(1, Math.max(0.65, Number(settings.minConfidence) || 0))
    const quota = dailyQuota(limits)
    const [shortPct, setShortPct] = React.useState(currentShort)
    const [rationale, setRationale] = React.useState('')
    const [confidence, setConfidence] = React.useState(minConfidence)
    const [evidence, setEvidence] = React.useState('')
    const [shortNote, setShortNote] = React.useState(directives.short?.note || '')
    const [longNote, setLongNote] = React.useState(directives.long?.note || '')
    const [shortFocus, setShortFocus] = React.useState((directives.short?.focus || []).join(' '))
    const [longFocus, setLongFocus] = React.useState((directives.long?.focus || []).join(' '))
    const [shortMax, setShortMax] = React.useState(directives.short?.maxNewPositions ?? '')
    const [longMax, setLongMax] = React.useState(directives.long?.maxNewPositions ?? '')
    const [notice, setNotice] = React.useState(null)
    const [orderDrafts, setOrderDrafts] = React.useState({})
    const [receipt, setReceipt] = React.useState(null)
    const [advice, setAdvice] = React.useState(null)
    const impact = t('panel.options.sideEffects', '提交会暂停这项计划的团队模拟任务，即使修改失败也可能已暂停。保存成功后，相关的模拟交易 Agent 授权将失效。')
    const saveLimit = async (row, current, next) => {
      if (busy || stale || !Number.isSafeInteger(next) || next <= 0) return
      const change = [row.id, t('panel.options.daily', '每日上限'), current || '—', '→', next].join(' ')
      if (globalThis.confirm?.([change, impact, t('panel.options.confirm', '确定保存吗？')].join('\n')) !== true) return
      setReceipt({ id: row.id, pending: true })
      const result = await onSaveCaps(row.id, { ...row.caps, maxDailyOrders: next })
      const ok = result?.pipeline?.id === row.id && Number(result.pipeline.caps?.maxDailyOrders) === next
      if (ok) setOrderDrafts(prev => ({ ...prev, [row.id]: undefined }))
      setReceipt({ id: row.id, ok, message: ok ? t('panel.options.saved', '每日上限已更新。') + ' ' + next
        : result?.error || t('panel.options.verify', '尚未确认新的上限，请先刷新核对。') })
    }

    React.useEffect(() => { setShortPct(currentShort) }, [currentShort])
    React.useEffect(() => {
      setShortNote(directives.short?.note || '')
      setLongNote(directives.long?.note || '')
      setShortFocus((directives.short?.focus || []).join(' '))
      setLongFocus((directives.long?.focus || []).join(' '))
      setShortMax(directives.short?.maxNewPositions ?? '')
      setLongMax(directives.long?.maxNewPositions ?? '')
    }, [directives.short?.at, directives.long?.at])

    const deltaPct = Math.abs(shortPct - currentShort)
    const stepBlocked = deltaPct > stepPct
    const dayBlocked = deltaPct > 0 && usedToday >= perDay

    const submit = async () => {
      setNotice(null)
      const patch = {
        rationale,
        confidence: Number(confidence),
        shortNote,
        longNote,
        shortFocus: parseSymbols(shortFocus),
        longFocus: parseSymbols(longFocus),
        shortMaxPositions: shortMax === '' ? null : Number(shortMax),
        longMaxPositions: longMax === '' ? null : Number(longMax),
      }
      if (deltaPct > 0) {
        patch.shortWeight = shortPct / 100
        patch.longWeight = (100 - shortPct) / 100
      }
      const ids = evidence.split(/[\s,，;；]+/).map((item) => item.trim().toUpperCase()).filter(Boolean)
      if (ids.length) patch.evidenceIds = ids
      const result = await onAllocate(patch)
      if (result?.ok) {
        setRationale('')
        setNotice({ tone: 'ok', text: (result.data?.changes || []).join('；') || '已保存。' })
      } else {
        setNotice({ tone: 'error', text: result?.error || '保存失败。' })
      }
    }

    const canSubmit = !busy && !stale && confidence >= minConfidence && confidence <= 1 && rationale.trim().length >= 8 && !stepBlocked && !dayBlocked

    const plans = data.pipelines || []
    return h('div', { className: 'lbx-settings' },
      stale ? h('div', { role: 'alert', className: 'lbt-banner lbt-warn' }, t('panel.options.needsRefresh', '请先刷新并核对最新设置，再保存。')) : null,
      h('section', null,
        h('h2', null, t('panel.options.general', '账户与显示')),
        h('div', { className: 'lbx-stack' },
          h('div', { className: 'lbx-row lbx-plain' },
            h(Line, { symbol: 'account', title: t('panel.mode.group', '交易模式'), description: environment, end: modePicker })),
          h('div', { className: 'lbx-row lbx-plain' },
            h(Line, { symbol: 'refresh', title: t('panel.options.sync', '数据刷新'),
              description: data.source ? t('panel.quote.source', '行情来源') + ' · ' + data.source : null,
              end: h('div', { className: 'lbt-topbar-actions' }, refresh) })))),
      h('section', null, h('h2', null, t('panel.options.rules', '插件交易规则')),
        h('p', { className: 'lbx-tip' }, t('panel.options.settingsInfo', '这里只改插件规则，不会下单，也不会改变账户的交易权限。')),
        h(Expander, { symbol: 'limits', title: t('panel.options.caps', '每日交易次数'),
          description: t('panel.options.capsHint', '按交易计划设置每天最多能下几笔订单') },
          plans.length ? plans.map(row => {
            const draft = orderDrafts[row.id]
            const current = String(row.caps?.maxDailyOrders ?? '')
            const value = draft ?? current
            const valid = Number.isSafeInteger(Number(value)) && Number(value) > 0
            const changed = value !== current && (!valid || Number(value) !== Number(current))
            const reply = receipt?.id === row.id ? receipt : null
            return h('div', { className: 'lbx-plan', key: row.id },
              h('div', { className: 'lbx-text' }, h('strong', null, row.name || row.id),
                h('span', null, [row.id, POOL_LABEL[row.pool] || row.pool, t('panel.options.used', '今日已用') + ' ' + (row.daily?.count ?? 0) + ' / ' + (current || '—')].filter(Boolean).join(' · ')),
                h('details', { className: 'lbx-plan-info' },
                  h('summary', null, t('panel.options.details', '其他限额和股票范围')),
                  h('p', null, [row.currency, t('panel.options.single', '单笔上限') + ' ' + num(row.caps?.maxOrderNotional, 0),
                    t('panel.options.total', '总额度') + ' ' + num(row.caps?.maxNotional, 0),
                    row.symbols?.length ? row.symbols.join(' ') : t('panel.options.frozen', '未指定股票，暂停交易')].filter(Boolean).join(' · ')))),
              h('div', { className: 'lbx-change' },
                h('label', null, t('panel.options.daily', '每日上限'), h('input', {
                  className: 'lbt-input', type: 'number', min: 1, step: 1, value, disabled: busy,
                  'aria-label': row.id + ' ' + t('panel.options.daily', '每日上限'), 'aria-invalid': changed && !valid,
                  onChange: event => { const next = event.target.value; setReceipt(null); setOrderDrafts(prev => ({ ...prev, [row.id]: next })) },
                })),
                h('button', { type: 'button', className: 'lbh-button', disabled: busy || stale || !changed || !valid,
                  'aria-label': row.id + ' ' + t('panel.action.save', '保存'),
                  onClick: () => saveLimit(row, current, Number(value)),
                }, reply?.pending ? t('panel.action.saving', '保存中…') : t('panel.action.save', '保存'))),
              changed && valid ? h('div', { className: 'lbt-banner lbt-warn lbx-full' }, current || '—', ' → ', value, ' · ', impact) : null,
              reply && !reply.pending ? h('p', { className: reply.ok ? 'lbt-ok lbx-full' : 'lbt-error lbx-full', role: reply.ok ? 'status' : 'alert' }, reply.message) : null,
              changed && !valid ? h('span', { className: 'lbt-error', role: 'status' }, t('panel.options.integer', '请输入大于 0 的整数。')) : null)
          }) : h('p', null, t('panel.options.empty', '还没有交易计划。')),
          h('div', { className: 'lbx-end' }, h('button', { type: 'button', className: 'lbh-button', disabled: busy, onClick: onGoPipelines }, t('panel.options.managePlans', '管理交易计划')))),
        h(Expander, { symbol: 'split', title: t('panel.options.split', '资金池分配'),
          description: t('panel.options.splitHint', '调整短线和长线预算，给 Agent 设定交易范围') },
          deltaPct ? h('p', { role: 'status' }, t('panel.options.edit', '尚未保存的更改')) : null,
          h('div', { className: 'lbx-balance', style: { '--lbx-split': shortPct + '%' } },
            h('strong', null, t('panel.options.short', '短线'), ' ', pct(shortPct / 100)),
            h('strong', null, t('panel.options.long', '长线'), ' ', pct((100 - shortPct) / 100))),
          h('p', null, t('panel.options.impact', '只影响今后的交易建议和预算，不会移动已有持仓或下单。')),
          onAdvice ? h('div', { className: 'lbx-advice' },
            h('button', { type: 'button', className: 'lbh-button', disabled: busy || advice === 'pending', onClick: async () => {
              setAdvice('pending')
              try { await onAdvice(); setAdvice(null) } catch { setAdvice('error') }
            } }, t('panel.options.ask', '请 Agent 帮我拟方案')),
            h('p', null, t('panel.options.draft', '只生成草稿，由你发送。已有草稿会保留。')),
            advice === 'error' ? h('p', { role: 'alert' }, t('panel.home.failed', '无法打开对话，请从侧边栏进入会话。')) : null) : null,
          h('details', { className: 'lbx-manual', onChange: () => setNotice(null) },
            h('summary', null, t('panel.options.manual', '手动调整预算和规则')),
            h('div', { className: 'lbt-form' },
              h(Field, { label: t('panel.options.weight', '短线预算占比'), full: true, hint: [
                t('panel.options.current', '当前') + ' ' + currentShort + '%', t('panel.options.perDay', '今日已调') + ' ' + usedToday + '/' + perDay,
                t('panel.options.step', '单次最多调整百分点') + ' ' + stepPct, t('panel.options.range', '范围') + ' ' + minPct + '%–' + maxPct + '%',
              ].join(' · ') },
                h('input', {
                  className: 'lbt-input',
                  type: 'range',
                  min: minPct,
                  max: maxPct,
                  step: 1,
                  value: shortPct,
                  'aria-label': t('panel.options.weight', '短线预算占比'), 'aria-valuetext': shortPct + '%',
                  onChange: (event) => setShortPct(Number(event.target.value)),
                })),
              h(Field, { label: t('panel.options.budget', '这次调整的置信度'), hint: `${t('panel.settings.confidenceHint', '低于该值的提案会被服务端拒绝')} · ${t('panel.options.low', '下限')} ${pct(minConfidence)}` },
                h('input', {
                  className: 'lbt-input',
                  type: 'number',
                  min: minConfidence,
                  max: 1,
                  step: 0.05,
                  value: confidence,
                  onChange: (event) => setConfidence(Number(event.target.value)),
                })),
              h(Field, { label: t('panel.options.evidence', '证据编号（可选）'), hint: t('panel.options.evidenceHelp', '用空格分隔。不填时按证据下限计算。') },
                h('input', {
                  className: 'lbt-input',
                  value: evidence,
                  placeholder: 'E000001 E000002',
                  onChange: (event) => setEvidence(event.target.value),
                })),
              h(Field, { label: t('panel.options.why', '调整理由（至少 8 个字，必填）'), full: true },
                h('textarea', {
                  className: 'lbt-textarea',
                  rows: 2,
                  value: rationale,
                  'aria-label': t('panel.options.why', '调整理由（至少 8 个字，必填）'),
                  onChange: (event) => setRationale(event.target.value),
                }))),
            stepBlocked
              ? h('div', { className: 'lbt-banner lbt-warn', role: 'status' },
                  t('panel.options.over', '超过单次调整上限，请缩小调整幅度或恢复当前比例。'))
              : dayBlocked
                ? h('div', { className: 'lbt-banner lbt-warn', role: 'status' },
                    t('panel.options.limitReached', '今天的调整次数已用完。恢复当前比例后，仍可修改 Agent 规则。'))
                : null,
            deltaPct ? h('button', { className: 'lbh-button', type: 'button', disabled: busy, onClick: () => setShortPct(currentShort) }, t('panel.options.restore', '恢复当前比例')) : null,
            h('h3', null, t('panel.options.instructions', 'Agent 必须遵守的规则')),
            h('div', { className: 'lbt-form' },
              ['short', 'long'].map((id) => {
                const isShort = id === 'short'
                const term = isShort ? t('panel.options.short', '短线') : t('panel.options.long', '长线')
                const note = isShort ? shortNote : longNote
                const focus = isShort ? shortFocus : longFocus
                const maxPositions = isShort ? shortMax : longMax
                return h(React.Fragment, { key: id },
                  h(Field, { label: term + ' · ' + t('panel.options.strategy', '策略指令'), full: true, hint: t('panel.options.noteHelp', '最多 200 字。对应的交易 Agent 必须遵守。') },
                    h('textarea', {
                      className: 'lbt-textarea',
                      rows: 2,
                      value: note,
                      'aria-label': term + ' · ' + t('panel.options.strategy', '策略指令'),
                      onChange: (event) => (isShort ? setShortNote : setLongNote)(event.target.value),
                    })),
                  h(Field, { label: term + ' · ' + t('panel.options.symbols', '可买入的股票'), hint: t('panel.options.symbolsHelp', '用空格分隔。填写后，只允许买入名单内的新股票。') },
                    h('input', {
                      className: 'lbt-input',
                      value: focus,
                      placeholder: '700.HK 9988.HK',
                      onChange: (event) => (isShort ? setShortFocus : setLongFocus)(event.target.value),
                    })),
                  h(Field, { label: term + ' · ' + t('panel.options.positions', '最多新增持仓数'), hint: t('panel.options.positionsHelp', '可填 0–20，留空表示不限。') },
                    h('input', {
                      className: 'lbt-input',
                      type: 'number',
                      min: 0,
                      max: 20,
                      value: maxPositions,
                      onChange: (event) => (isShort ? setShortMax : setLongMax)(event.target.value),
                    })))
              })),
            notice ? h('p', { className: notice.tone === 'ok' ? 'lbt-ok' : 'lbt-error', role: notice.tone === 'ok' ? 'status' : 'alert' }, notice.text) : null,
            h('div', { className: 'lbx-end' },
              rationale.trim().length < 8 ? h('p', null, t('panel.options.reason', '请填写至少 8 个字的调整理由。')) : null,
              h('button', { type: 'button', className: 'lbh-button lbh-primary', disabled: !canSubmit, onClick: submit },
                poolBusy ? t('panel.action.saving', '保存中…') : t('panel.settings.save', '保存分配')))))),
      h('section', null, h('h2', null, t('panel.options.info', '规则与状态 · 只读')),
        h(Expander, { symbol: 'pairing', title: t('panel.options.safety', '账户保护'),
          description: t('panel.options.safetyHint', '查看账户限额和风险保护规则') },
          h('dl', { className: 'lbx-values' },
            quota.rows.map(row => h('div', { key: row.currency }, h('dt', null, row.currency + ' · ' + t('panel.options.used', '今日已用')),
              h('dd', null, row.count + ' / ' + row.limit + ' · ' + num(row.notional, 0) + ' / ' + num(row.notionalLimit, 0)))),
            entry(t('panel.options.single', '单笔上限'), settings.maxOrderNotional && typeof settings.maxOrderNotional === 'object'
              ? Object.entries(settings.maxOrderNotional).map(([code, value]) => code + ' ' + num(value, 0)).join(' / ')
              : num(settings.maxOrderNotional, 0)),
            entry(t('panel.options.drift', '允许的价格偏差'), percent(driftRatio(settings.maxPriceDriftPct), false)),
            entry(t('panel.options.confidence', '置信度下限 / 目标'), pct(minConfidence) + ' / ' + pct(settings.targetConfidence)),
            entry(t('panel.options.stops', '止损 / 止盈 / 持有天数'), [pct(settings.stopLossPct), pct(settings.takeProfitPct), settings.maxHoldDays || '—'].join(' / ')))),
        h(Expander, { symbol: 'diagnostics', title: t('panel.options.runtime', '后台运行'),
          description: t('panel.options.runtimeHint', '查看自动检查、汇率和模拟成交方式') },
          h('dl', { className: 'lbx-values' },
            entry(t('panel.options.watch', '自动检查'), data.watchdog?.label || (settings.watchdog?.enabled ? t('panel.options.on', '已开启') : t('panel.options.off', '未开启'))),
            data.watchdog?.lastRunAt ? entry(t('panel.options.last', '上次检查'), timeText(data.watchdog.lastRunAt)) : null,
            entry(t('panel.options.fx', '汇率折算'), data.fx?.label || t('panel.options.builtin', '使用内置汇率')),
            data.fx?.missing?.length ? entry(t('panel.options.excluded', '缺少汇率，未计入预算'), data.fx.missing.join('、')) : null,
            entry(t('panel.options.fill', '模拟成交'), data.fillModel || '—'),
            entry(t('panel.options.validity', '有效期：提案 / 审核后'), ttlText(settings.proposalTtlMs, 10) + ' / ' + ttlText(settings.approvalTtlMs, 5)),
            entry(t('panel.options.window', '业绩统计天数'), settings.perfWindowDays || 90)),
          h('p', null, t('panel.options.alert', '后台检查不需要打开面板。在长桥模拟盘和实盘中，检查只会提醒，不会自动撤单或平仓。')))),
      reset ? h('section', null, h('h2', null, t('panel.options.testing', '本地模拟测试')),
        h(Expander, { symbol: 'refresh', title: t('panel.options.reset', '重置今日计数'), description: t('panel.options.resetHint', '仅清零本地模拟的账户和交易计划计数，不影响长桥账户') },
          h('div', { className: 'lbx-end' }, reset))) : null)
  }

  return { SettingsPage }
})
