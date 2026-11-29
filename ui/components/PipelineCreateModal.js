// PipelineCreateModal — components/PipelineCreateModal
define('components/PipelineCreateModal', ['core/locale', 'core/format', 'core/constants', 'components/primitives', 'components/table', 'components/modal'], (locale, format, constants, primitives, table, modal) => {
const { t, EN_PANEL } = locale
const { money, num, percent, pct, parseSymbols, timeText } = format
const { POOL_LABEL, CAP_FIELDS, KIND_LABEL, RISK_LABEL, CURRENCIES, DEFAULT_CAPS } = constants
const { Card, Field, Badge, Empty, Stat, Meter } = primitives
const { Table } = table
const { Modal } = modal
  function PipelineCreateModal({ busy, error, onCancel, onSubmit }) {
    const [theme, setTheme] = React.useState('')
    const [pool, setPool] = React.useState('short')
    const [capital, setCapital] = React.useState('100000')
    const [currency, setCurrency] = React.useState('HKD')
    const [name, setName] = React.useState('')
    const [note, setNote] = React.useState('')
    const [localError, setLocalError] = React.useState(null)

    const submit = () => {
      const direction = theme.trim()
      if (!direction) return setLocalError('一句话写清楚这条线做什么，例如「港股半导体」。')
      const amount = Number(capital)
      if (!Number.isFinite(amount) || amount <= 0) return setLocalError('资金必须是正数。')
      if (amount < 100) return setLocalError('这笔钱太小了：至少 100。')
      setLocalError(null)
      onSubmit({
        pool,
        theme: direction,
        capital: amount,
        currency,
        name: name.trim(),
        note: note.trim(),
      })
    }

    return h(Modal, { title: '新建管线', wide: true, onClose: onCancel, busy },
      h('p', { className: 'lbt-modal-desc' },
          '你只决定两件事：这笔钱多少、往哪个方向做。资产类别、风险等级、市场、单笔/每日上限都由这条管线自己的团队定；标的白名单也由团队研究后写进来。'),
        h('div', { className: 'lbt-form' },
          h(Field, { label: '方向（一句话）', full: true },
            h('input', {
              className: 'lbt-input',
              value: theme,
              autoFocus: true,
              'aria-label': '方向说明',
              placeholder: '港股半导体',
              maxLength: 40,
              onChange: (event) => setTheme(event.target.value),
            })),
          h(Field, { label: '所属资金池' },
            h('select', {
              className: 'lbt-sel',
              value: pool,
              'aria-label': '所属资金池',
              onChange: (event) => setPool(event.target.value),
            },
            h('option', { value: 'short' }, '短线池'),
            h('option', { value: 'long' }, '长线池'))),
          h(Field, { label: '资金', hint: '这条线最多能动这么多' },
            h('input', {
              className: 'lbt-input lbt-num-input',
              type: 'number',
              min: 100,
              step: 1000,
              value: capital,
              'aria-label': '资金',
              onChange: (event) => setCapital(event.target.value),
            })),
          h(Field, { label: '币种' },
            h('select', {
              className: 'lbt-sel',
              value: currency,
              'aria-label': '币种',
              onChange: (event) => setCurrency(event.target.value),
            },
            CURRENCIES.map((value) => h('option', { key: value, value }, value)))),
          h(Field, { label: '名称（可选）', hint: '留空就用方向当名字' },
            h('input', {
              className: 'lbt-input',
              value: name,
              'aria-label': '管线名称',
              placeholder: '港股半导体',
              maxLength: 40,
              onChange: (event) => setName(event.target.value),
            })),
          h(Field, { label: '备注（可选）', full: true },
            h('input', {
              className: 'lbt-input',
              value: note,
              'aria-label': '备注',
              maxLength: 200,
              placeholder: '为什么开这条线（可以留空）',
              onChange: (event) => setNote(event.target.value),
            }))),
        localError || error ? h('p', { className: 'lbt-error', role: 'alert' }, localError || error) : null,
        h('p', { className: 'lbt-muted' },
          '按资金自动推导：总额度 = 这笔钱，单笔 ≤ 25%，每日 4 笔/50%，持仓 ≤ 5 只。创建后再用「开团队」把提示词交给一条子 agent 团队，由它填白名单和上限。'),
        h('div', { className: 'lbt-modal-actions' },
          h('button', { type: 'button', className: 'lbt-btn', onClick: onCancel, disabled: busy }, t('panel.action.cancel', '取消')),
          h('button', {
            type: 'button',
            className: 'lbt-btn lbt-btn-primary',
            disabled: busy,
            onClick: submit,
          }, busy ? t('panel.action.creating', '创建中…') : t('panel.action.create', '创建管线'))))
  }


  return { PipelineCreateModal }
})
