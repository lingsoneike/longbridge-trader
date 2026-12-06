// ModeSwitch — 当前交易账户与模式切换。
define('components/ModeSwitch', ['core/locale'], (locale) => {
  const { t } = locale

  function modeChoices(data) {
    const options = [
      { id: 'paper', label: t('panel.mode.paper', '插件模拟盘'), hint: '只用插件本地账本，不需要券商凭证。' },
      { id: 'broker-paper', label: t('panel.mode.brokerPaper', '长桥模拟盘'), hint: '需要长桥模拟账户专用的 OpenAPI 模拟盘凭证（paper token）。' },
      { id: 'live', label: t('panel.mode.live', '实盘'), hint: '真实券商账户。切换前需要确认。' },
    ]
    if (Array.isArray(data?.modeOptions)) {
      return options.map(option => {
        const gate = data.modeOptions.find(item => item.mode === option.id)
        const readOnly = gate?.readOnly === true
        return { ...option, allowed: gate?.allowed === true, readOnly, code: gate?.code, reason: gate?.reason,
          hint: readOnly ? '仅查看模拟账户的资产、持仓和委托，不会下单或撤单。' : option.hint }
      })
    }
    // An older server doesn't advertise entry gates. Keep its existing behavior.
    const paperOnly = data?.mode === 'paper' && data.teamPaperOperator === true
    return options.map(option => paperOnly && option.id !== 'paper' ? {
      ...option, allowed: false, code: 'PAPER_ONLY', reason: '当前只允许插件本地模拟，不能切换到这个模式。',
    } : { ...option, allowed: true })
  }

  function ModeSwitch({ mode, choices, busy, onPick }) {
    const localOnly = mode === 'paper' && choices.find(option => option.id === 'broker-paper')?.code === 'PAPER_ONLY'
    return h('div', {
      className: 'lbt-segmented', role: 'group', 'aria-label': t('panel.mode.group', '交易模式'),
    }, choices.map((option) => {
      const current = mode === option.id
      const locked = !option.allowed
      const disabled = Boolean(busy || current || locked)
      const hint = locked ? option.reason || t('panel.mode.unavailable', '不可用') : option.hint
      return h('button', {
        key: option.id,
        type: 'button',
        className: `lbt-seg${current ? ' lbt-seg-on' : ''}${locked ? ' lbt-seg-locked' : ''}${option.id === 'live' ? ' lbt-seg-live' : ''}`,
        'aria-pressed': current,
        'aria-label': locked ? `${option.label}：${hint}` : undefined,
        disabled,
        title: hint,
        onClick: disabled ? undefined : () => onPick(option.id),
      }, option.label,
      localOnly && current ? h('span', { className: 'lbt-seg-note' }, t('panel.mode.localOnly', '仅本地'))
        : locked ? h('span', { className: 'lbt-seg-note' }, t('panel.mode.unavailable', '不可用'))
          : option.readOnly ? h('span', { className: 'lbt-seg-note' }, '只读') : null)
    }))
  }

  return { ModeSwitch, modeChoices }
})
