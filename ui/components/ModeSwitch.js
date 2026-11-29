// ModeSwitch — components/ModeSwitch
define('components/ModeSwitch', ['core/locale'], (locale) => {
const { t } = locale
  function ModeSwitch({ mode, busy, onPick }) {
    const options = [
      { id: 'paper', label: t('panel.mode.paper', '插件模拟'), hint: '本地账本，不碰真钱' },
      { id: 'broker-paper', label: t('panel.mode.brokerPaper', '长桥模拟'), hint: '长桥 paper 账户，不碰真钱' },
      { id: 'live', label: t('panel.mode.live', '实盘'), hint: '真实券商账户，需要凭证或 CLI' },
    ]
    return h('div', { className: 'lbt-segmented', role: 'group', 'aria-label': t('panel.mode.group', '运行模式') },
      options.map((option) =>
        h('button', {
          key: option.id,
          type: 'button',
          className: `lbt-seg${mode === option.id ? ' lbt-seg-on' : ''}`,
          'aria-pressed': mode === option.id,
          disabled: busy || mode === option.id,
          title: option.hint,
          onClick: () => onPick(option.id),
        }, option.label)))
  }


  return { ModeSwitch }
})
