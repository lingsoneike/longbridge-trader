// SettingsPage — pages/SettingsPage
define('pages/SettingsPage', ['core/locale', 'core/format', 'core/constants', 'components/primitives', 'components/table'], (locale, format, constants, primitives, table) => {
const { t, EN_PANEL } = locale
const { money, num, percent, pct, parseSymbols, timeText, dailyQuota, driftRatio } = format
const { POOL_LABEL, CAP_FIELDS, KIND_LABEL, RISK_LABEL, CURRENCIES, DEFAULT_CAPS } = constants
const { Card, Field, Badge, Empty, Stat, Meter } = primitives
const { Table } = table
  function ttlText(ms, fallbackMinutes) {
    const value = Number(ms)
    if (!Number.isFinite(value) || value <= 0) return `${fallbackMinutes} 分钟`
    if (value >= 60_000) return `${Math.round(value / 60_000)} 分钟`
    return `${Math.round(value / 1000)} 秒`
  }

  function SettingsPage({ data, busy, error, onAllocate, onGoPipelines, onSaveCaps }) {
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

    const canSubmit = !busy && rationale.trim().length >= 8 && !stepBlocked && !dayBlocked

    return h('div', { className: 'lbt-manage', role: 'tabpanel', id: 'lbt-panel-settings', 'aria-labelledby': 'lbt-tab-settings' },
      h(Card, {
        title: '资金池分配',
        hint: `今日已调 ${usedToday}/${perDay} 次 · 单次最多 ${stepPct} 个百分点 · 区间 ${minPct}%~${maxPct}%`,
      },
        h('div', { className: 'lbt-weights' },
          ['short', 'long'].map((id) =>
            h('div', { key: id, className: 'lbt-weight' },
              h('span', null, POOL_LABEL[id]),
              h('strong', null, pct(Number(weights[id]) || 0))))),
        h('div', { className: 'lbt-form' },
          h(Field, { label: `短线权重（${pct(shortPct / 100)}）`, hint: `长线自动 ${pct((100 - shortPct) / 100)}` },
            h('input', {
              className: 'lbt-input',
              type: 'range',
              min: minPct,
              max: maxPct,
              step: 1,
              value: shortPct,
              'aria-label': '短线池权重',
              onChange: (event) => setShortPct(Number(event.target.value)),
            })),
          h(Field, { label: '这次调整的置信度', hint: `${t('panel.settings.confidenceHint', '低于该值的提案会被服务端拒绝')}（下限 ${pct(minConfidence)}）` },
            h('input', {
              className: 'lbt-input',
              type: 'number',
              min: minConfidence,
              max: 1,
              step: 0.05,
              value: confidence,
              onChange: (event) => setConfidence(Number(event.target.value)),
            })),
          h(Field, { label: '证据编号（可选）', hint: '如 E000001 E000004，用来支撑这次调钱；不填按证据下限算' },
            h('input', {
              className: 'lbt-input',
              value: evidence,
              placeholder: 'E000001 E000002',
              onChange: (event) => setEvidence(event.target.value),
            })),
          h(Field, { label: '为什么这样调（至少 8 个字，必填）', full: true },
            h('textarea', {
              className: 'lbt-textarea',
              rows: 2,
              value: rationale,
              'aria-label': '调整理由',
              onChange: (event) => setRationale(event.target.value),
            }))),
        stepBlocked
          ? h('div', { className: 'lbt-banner lbt-warn', role: 'status' },
              `这次要动 ${deltaPct} 个百分点，超过单次上限 ${stepPct} 点：分几次调，或者只改下面的池指令。`)
          : dayBlocked
            ? h('div', { className: 'lbt-banner lbt-warn', role: 'status' },
                `今天已经调过 ${usedToday} 次权重（上限 ${perDay} 次）：今天只能改池指令，明天再动权重。`)
            : null,
        h('p', { className: 'lbt-muted' },
          '权重只影响今后的提案与池预算；已成交的持仓不会自动搬家，要换池得先平仓。真实账户没有被碰过——这是额度分配，不是交易。'),
        h('hr', { className: 'lbt-hr' }),
        h('h4', { className: 'lbt-subhead' }, '池指令（硬约束，不受每日调权重限制）'),
        h('div', { className: 'lbt-form' },
          ['short', 'long'].map((id) => {
            const isShort = id === 'short'
            const note = isShort ? shortNote : longNote
            const focus = isShort ? shortFocus : longFocus
            const maxPositions = isShort ? shortMax : longMax
            return h(React.Fragment, { key: id },
              h(Field, { label: `${POOL_LABEL[id]}策略指令`, full: true, hint: '≤200 字，会作为硬约束发给对应的交易 Agent' },
                h('textarea', {
                  className: 'lbt-textarea',
                  rows: 2,
                  value: note,
                  'aria-label': `${POOL_LABEL[id]}策略指令`,
                  onChange: (event) => (isShort ? setShortNote : setLongNote)(event.target.value),
                })),
              h(Field, { label: `${POOL_LABEL[id]}重点标的`, hint: '空格分隔；非空即成为硬约束，名单外不许开新仓' },
                h('input', {
                  className: 'lbt-input',
                  value: focus,
                  placeholder: '700.HK 9988.HK',
                  onChange: (event) => (isShort ? setShortFocus : setLongFocus)(event.target.value),
                })),
              h(Field, { label: `${POOL_LABEL[id]}最多新仓`, hint: '留空=不限，0~20' },
                h('input', {
                  className: 'lbt-input',
                  type: 'number',
                  min: 0,
                  max: 20,
                  value: maxPositions,
                  onChange: (event) => (isShort ? setShortMax : setLongMax)(event.target.value),
                })))
          })),
        error ? h('p', { className: 'lbt-error', role: 'alert' }, error) : null,
        notice ? h('p', { className: notice.tone === 'ok' ? 'lbt-ok' : 'lbt-error', role: notice.tone === 'ok' ? 'status' : 'alert' }, notice.text) : null,
        h('div', { className: 'lbt-modal-actions' },
          h('button', { type: 'button', className: 'lbt-btn lbt-btn-primary', disabled: !canSubmit, onClick: submit },
            busy ? t('panel.action.saving', '保存中…') : t('panel.settings.save', '保存分配')))),

      h(Card, {
        title: '账户闸门（只读）',
        hint: '每日下单笔数/名义等来自插件配置，面板只读',
      },
        h('dl', { className: 'lbt-kv' },
          h('dt', null, '今日下单（按币种）'),
          quota.rows.map((row) => h('dd', { key: row.currency },
            `${row.currency} ${row.count} / ${row.limit} 笔 · ${num(row.notional, 0)} / ${num(row.notionalLimit, 0)}`)),
          h('dt', null, '单笔上限'), h('dd', null,
            typeof settings.maxOrderNotional === 'object'
              ? Object.entries(settings.maxOrderNotional).map(([code, value]) => `${code} ${num(value, 0)}`).join(' / ')
              : num(settings.maxOrderNotional, 0)),
          h('dt', null, '价格漂移'), h('dd', null, percent(driftRatio(settings.maxPriceDriftPct), false)),
          h('dt', null, '置信度下限 / 目标'), h('dd', null, `${pct(minConfidence)} / ${pct(settings.targetConfidence)}`),
          h('dt', null, '止损 / 止盈 / 持有'), h('dd', null,
            `${pct(settings.stopLossPct)} / ${pct(settings.takeProfitPct)} / ${settings.maxHoldDays || '—'} 天`)),
        h('p', { className: 'lbt-muted' },
          '这些是插件配置（cordis.patch.yml），改配置要宿主重载插件才生效；面板不写配置文件，免得一次点击改掉整个账户的闸门。')),

      h(Card, {
        title: '运行策略（只读）',
        hint: '常驻巡检、汇率、模拟盘成交约束都来自插件配置',
      },
        h('dl', { className: 'lbt-kv' },
          h('dt', null, '常驻巡检'),
          h('dd', null, data.watchdog?.label || (settings.watchdog?.enabled ? '已启用' : '未启用'),
            data.watchdog?.lastRunAt ? h('span', { className: 'lbt-muted' }, ` · 上次 ${timeText(data.watchdog.lastRunAt)}`) : null),
          h('dt', null, '券商侧巡检'), h('dd', null, '只报警：券商持仓的开仓时间与条件单不归插件管'),
          h('dt', null, '汇率折算'), h('dd', null, data.fx?.label || '未配置，按内置表折算'),
          h('dt', null, '缺汇率时'),
          h('dd', null, (data.fx?.missing || []).length
            ? `以下币种没有汇率，预算不计入：${(data.fx.missing || []).join('、')}`
            : '所有持仓币种都有汇率'),
          h('dt', null, '模拟盘成交'), h('dd', null, data.fillModel || '—'),
          h('dt', null, '票据有效期'),
          h('dd', null, `${ttlText(settings.proposalTtlMs, 10)} 提案 / ${ttlText(settings.approvalTtlMs, 5)} 审核后`),
          h('dt', null, '业绩窗口'), h('dd', null, `${settings.perfWindowDays || 90} 天`)),
        h('p', { className: 'lbt-muted' },
          '常驻巡检在插件里跑（不依赖面板打开）；长桥模拟盘与实盘只报警，撤单与平仓仍要在券商那边做。')),

      h(Card, {
        title: '管线上限（每条线自己的交易次数）',
        hint: '每日笔数在这里直接改；其余上限在管线详情里改',
        actions: h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', onClick: onGoPipelines }, '去管线管理'),
      },
        h(Table, {
          head: [{ label: '管线' }, { label: '池' }, { label: '今日/每日笔数' }, { label: '单笔', num: true }, { label: '总额度', num: true }, { label: '白名单' }, { label: '操作' }],
          rows: (data.pipelines || []).map((row) => {
            const draft = orderDrafts[row.id]
            const value = draft === undefined ? String(row.caps?.maxDailyOrders ?? '') : draft
            const dirty = draft !== undefined && String(draft) !== String(row.caps?.maxDailyOrders ?? '')
            return h('tr', { key: row.id },
              h('td', null, `${row.id} ${row.name}`),
              h('td', null, POOL_LABEL[row.pool] || row.pool),
              h('td', null,
                h('span', { className: 'lbt-muted' }, `${row.daily?.count ?? 0} / `),
                h('input', {
                  className: 'lbt-input lbt-input-xs',
                  type: 'number',
                  min: 1,
                  value,
                  'aria-label': `${row.id} 每日笔数`,
                  onChange: (event) => setOrderDrafts((prev) => ({ ...prev, [row.id]: event.target.value })),
                })),
              h('td', { className: 'lbt-num' }, num(row.caps?.maxOrderNotional, 0)),
              h('td', { className: 'lbt-num' }, num(row.caps?.maxNotional, 0)),
              h('td', null, (row.symbols || []).length ? `${row.symbols.slice(0, 3).join(' ')}${row.symbols.length > 3 ? ` +${row.symbols.length - 3}` : ''}` : '空白名单（冻结）'),
              h('td', null,
                h('button', {
                  type: 'button',
                  className: 'lbt-btn lbt-btn-sm',
                  disabled: busy || !dirty || !(Number(value) > 0),
                  onClick: () => onSaveCaps(row.id, { ...row.caps, maxDailyOrders: Number(value) }),
                }, '保存')))
          }),
          empty: '还没有管线',
        }),
        h('p', { className: 'lbt-muted' },
          '每日名义上限要满足「每日名义 ≤ 总额度 × 每日笔数」；调小笔数时如果这条线已经超了，保存会被拒并说明原因。')))
  }

  return { SettingsPage }
})
