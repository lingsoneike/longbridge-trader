// Preview and save an explicitly selected local pilot, without activating it.
define('components/PilotDraftForm', ['core/constants'], (constants) => {
  const { POOL_LABEL, TEAM_DRAFT_PREVIEW, TEAM_DRAFT_SAVE } = constants
  const limits = [
    ['maxOrderNotional', '单笔名义上限', false],
    ['maxDailyNotional', '每日名义上限', false],
    ['maxOrdersPerDay', '每日笔数上限', true],
    ['maxOrdersPerCycle', '每轮笔数上限', true],
  ]
  const keys = ['pilotUntil', ...limits.map(([key]) => key)]
  const zonedIsoTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/
  const metric = (label, value) => h('div', null, h('dt', null, label), h('dd', null, value ?? '—'))
  const amount = (currency, value) => Number.isFinite(value) ? `${currency} ${value.toLocaleString('zh-CN', { maximumSignificantDigits: 21 })}` : '—'
  const field = (label, input, hint, full = false) => h('label', { key: input.props.name, className: `lbt-field${full ? ' lbt-field-full' : ''}` },
    h('span', { className: 'lbt-field-label' }, label), input, hint ? h('small', null, hint) : null)

  function PilotDraftForm({ row, busy, report, onTeamReport }) {
    const { pipeline, draft } = row
    const [values, setValues] = React.useState(() => Object.fromEntries(keys.map(key => [key, String(draft.defaults[key] ?? '')])))
    const [validation, setValidation] = React.useState(null)
    const request = { pilotUntil: values.pilotUntil.trim(), ...Object.fromEntries(limits.map(([key]) => [key, Number(values[key])])) }
    const preview = report?.action === TEAM_DRAFT_PREVIEW && report.result?.pipeline === pipeline && report.result.digest && report.result.spec
      && keys.every(key => Object.is(request[key], report.request[key])) ? report.result : null
    const spec = preview?.spec
    const caps = { ...draft.maxima, maxOrdersPerCycle: Math.min(Math.max(request.maxOrdersPerDay, 1), draft.maxima.maxOrdersPerDay) }
    const submit = event => {
      event.preventDefault()
      if (busy) return
      if (!zonedIsoTime.test(request.pilotUntil) || !Number.isFinite(Date.parse(request.pilotUntil))) {
        setValidation('请填写带时区的 ISO 到期时间，例如 2027-01-31T16:00:00+08:00 或使用 UTC（Z）。')
        return
      }
      for (const [key, label, count] of limits) {
        const value = request[key]
        if (!Number.isFinite(value) || value <= 0 || value > caps[key] || (count && !Number.isSafeInteger(value))) {
          setValidation(`${label}须为有效${count ? '正整数' : '正数'}，并且不超过填写上限。`)
          return
        }
      }
      if (request.maxDailyNotional < request.maxOrderNotional) {
        setValidation('每日名义上限不能低于单笔名义上限。')
        return
      }
      setValidation(null)
      return onTeamReport(TEAM_DRAFT_PREVIEW, { pipeline }, request)
    }
    const input = (name, props) => h('input', {
      className: 'lbt-input', name, disabled: busy, required: true, value: values[name], ...props,
      onChange: (event) => {
        const value = event.target.value
        setValues(previous => ({ ...previous, [name]: value }))
        setValidation(null)
      },
    })

    return h('div', { className: 'lbt-operator lbt-pilot-draft' },
      h('header', { className: 'lbt-pilot-head' },
        h('div', null, h('h3', null, '配置本地模拟试点'), h('p', null, '先预览再确认保存。保存不会激活试点、开启轮次、创建调度或下单。'))),
      h('dl', { className: 'lbt-pilot-metrics' },
        metric('白名单标的', draft.symbols.join('、')), metric('管线资金', amount(draft.currency, draft.capital)),
        metric('资金池', POOL_LABEL[draft.pool] || draft.pool), metric('交易所时区', draft.exchangeTimezone)),
      h('form', { className: 'lbt-operator-form', onSubmit: submit },
        field('试点到期时间', input('pilotUntil', { type: 'text', placeholder: '2027-01-31T16:00:00+08:00', autoComplete: 'off', spellCheck: false }), 'ISO 时间，须包含时区偏移（例如 +08:00），或以 Z 表示 UTC。', true),
        ...limits.map(([key, label, count]) => field(count ? label : `${label}（${draft.currency}）`,
          input(key, { type: 'number', min: count ? 1 : 0, max: caps[key], step: count ? 1 : 'any' }),
          `最高 ${count ? caps[key] : amount(draft.currency, caps[key])}`)),
        validation ? h('p', { className: 'lbt-banner lbt-error lbt-pilot-error lbt-field-full', role: 'alert' }, validation) : null,
        h('div', { className: 'lbt-operator-submit lbt-field-full' }, h('button', { type: 'submit', className: 'lbt-btn lbt-btn-primary', disabled: busy }, '预览试点配置'))),
      spec ? h('section', { className: 'lbt-operator-tickets', 'aria-label': '试点配置预览', 'aria-live': 'polite' },
        h('h4', null, '试点配置预览 · 尚未保存'),
        h('dl', { className: 'lbt-pilot-metrics' },
          metric('管线', preview.pipeline), metric('白名单标的', spec.symbols?.join('、')),
          metric('管线资金', amount(spec.currency, spec.capital)), metric('资金池', POOL_LABEL[spec.pool] || spec.pool),
          ...limits.map(([key, label, count]) => metric(label, count ? spec[key] : amount(spec.currency, spec[key]))),
          metric('试点到期（ISO）', spec.pilotUntil), metric('交易所时区', spec.timezone),
          metric('轮次时隙', spec.everyMinutes == null ? null : `${spec.everyMinutes} 分钟（人工开启）`),
          metric('轮次租约', spec.runtime?.leaseSeconds == null ? null : `${spec.runtime.leaseSeconds} 秒`),
          metric('行情最大时龄', spec.maxMarketDataAgeMs == null ? null : `${spec.maxMarketDataAgeMs / 1000} 秒`),
          metric('最少证据数', spec.minEvidence), metric('提案理由最少字数', spec.minThesisChars)),
        h('p', { className: 'lbt-muted lbt-pilot-error' }, `配置摘要：${preview.digest}`),
        h('div', { className: 'lbt-operator-submit' }, h('button', {
          type: 'button', className: 'lbt-btn lbt-btn-primary', disabled: busy,
          onClick: () => onTeamReport(TEAM_DRAFT_SAVE, { pipeline }, { ...request, digest: preview.digest, confirm: 'SAVE_LOCAL_PAPER_PILOT' }),
        }, '确认保存试点配置'))) : null)
  }

  return { PilotDraftForm }
})
