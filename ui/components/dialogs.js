// dialogs — 三个「打一个字才能过」的确认框。
// 破坏性操作（切实盘 / 删除 / 平仓）都要用户手输短语，避免一次误点成交；
// 外壳统一走 components/modal，只有正文和确认按钮不同。
define('components/dialogs', ['core/locale', 'core/format', 'components/modal'], (locale, format, modal) => {
  const { t } = locale
  const { num } = format
  const { Modal, CancelButton } = modal

  function dangerButton({ keyName, label, busy, disabled, onClick, primary }) {
    return h('button', {
      key: keyName,
      type: 'button',
      className: `lbt-btn ${primary ? 'lbt-btn-danger' : 'lbt-btn-danger-ghost'}`,
      disabled: Boolean(busy) || Boolean(disabled),
      onClick,
    }, label)
  }

  function TypedConfirm({ title, description, hint, expected, label, busy, error, localError, onCancel, onConfirm }) {
    const [text, setText] = React.useState('')
    return h(Modal, {
      title,
      label: title,
      description,
      tone: 'danger',
      busy,
      onClose: busy ? undefined : onCancel,
      footer: [
        h(CancelButton, { key: 'cancel', busy, onClick: onCancel }, t('panel.action.cancel', '取消')),
        dangerButton({
          keyName: 'confirm',
          label,
          busy,
          disabled: text.trim().toUpperCase() !== expected,
          primary: true,
          onClick: () => onConfirm(expected),
        }),
      ],
    },
    hint ? h('p', { className: 'lbt-muted' }, hint) : null,
    h('p', { className: 'lbt-muted' }, `确认请原样输入：${expected}`),
    h('input', {
      className: 'lbt-input',
      value: text,
      autoFocus: true,
      placeholder: expected,
      'aria-label': '确认短语',
      onChange: (event) => setText(event.target.value),
    }),
    localError || error ? h('p', { className: 'lbt-error', role: 'alert' }, localError || error) : null)
  }

  function ConfirmLive({ busy, error, onCancel, onConfirm }) {
    return h(TypedConfirm, {
      title: t('panel.live.title', '切换到实盘？'),
      description: t('panel.live.body', '实盘会真的下发券商订单，且不再受模拟盘账本保护。票据流程、置信度闸门和风控上限仍然生效，但成交不可撤销。'),
      hint: t('panel.live.hint', '这是一次性切换，刷新页面不会自动回到模拟盘。'),
      expected: 'LIVE',
      label: busy ? t('panel.live.busy', '切换中…') : t('panel.live.action', '切到实盘'),
      busy,
      error,
      onCancel,
      onConfirm,
    })
  }

  function DeleteConfirm({ title, hint, busy, error, phrase = 'DELETE', confirmLabel, busyLabel, onCancel, onConfirm }) {
    const expected = String(phrase || 'DELETE').toUpperCase()
    const [text, setText] = React.useState('')
    const [localError, setLocalError] = React.useState(null)
    const submit = () => {
      if (text.trim().toUpperCase() !== expected) {
        setLocalError(`要把 ${expected} 原样输进去才能继续。`)
        return
      }
      setLocalError(null)
      onConfirm(expected)
    }
    return h(Modal, {
      title,
      label: title,
      description: hint,
      tone: 'danger',
      busy,
      onClose: busy ? undefined : onCancel,
      footer: [
        h(CancelButton, { key: 'cancel', busy, onClick: onCancel }, t('panel.action.cancel', '取消')),
        dangerButton({
          keyName: 'confirm',
          label: busy ? (busyLabel || t('panel.action.saving', '删除中…')) : (confirmLabel || t('panel.action.confirmDelete', '确认删除')),
          busy,
          onClick: submit,
        }),
      ],
    },
    h('p', { className: 'lbt-muted' },
      expected === 'DELETE'
        ? t('panel.delete.hint', '删除是人的决定：把 DELETE 输进来才能继续。')
        : t('panel.typedConfirm.hint', `输入 ${expected} 确认才能继续。`)),
    h('input', {
      className: 'lbt-input',
      value: text,
      autoFocus: true,
      'aria-label': '确认短语',
      placeholder: expected,
      onChange: (event) => setText(event.target.value),
    }),
    localError || error ? h('p', { className: 'lbt-error', role: 'alert' }, localError || error) : null)
  }

  /** Flattening a paper position is destructive: it needs the typed phrase, not a click. */
  function ClosePositionConfirm({ target, busy, error, onCancel, onConfirm }) {
    const symbol = target?.symbol || ''
    const expected = `CLOSE ${symbol}`
    const [text, setText] = React.useState('')
    const [localError, setLocalError] = React.useState(null)
    const submit = () => {
      if (text.trim().toUpperCase() !== expected) {
        setLocalError(`要把 ${expected} 原样输进去。`)
        return
      }
      setLocalError(null)
      onConfirm(target)
    }
    return h(Modal, {
      title: `平仓 ${symbol}？`,
      label: `平仓 ${symbol}`,
      tone: 'danger',
      busy,
      onClose: busy ? undefined : onCancel,
      footer: [
        h(CancelButton, { key: 'cancel', busy, onClick: onCancel }, t('panel.action.cancel', '取消')),
        dangerButton({
          keyName: 'confirm',
          label: busy ? t('panel.closePosition.busy', '平仓中…') : t('panel.closePosition.action', '市价平仓'),
          busy,
          onClick: submit,
        }),
      ],
    },
    h('p', { className: 'lbt-muted' },
      `按最新价市价卖出 ${num(target?.quantity, 0)} 股，成交后这笔记账为已实现盈亏。只动模拟账本。`),
    h('p', { className: 'lbt-muted' }, `确认请原样输入：${expected}`),
    h('input', {
      className: 'lbt-input',
      value: text,
      autoFocus: true,
      'aria-label': '平仓确认短语',
      placeholder: expected,
      onChange: (event) => setText(event.target.value),
    }),
    localError || error ? h('p', { className: 'lbt-error', role: 'alert' }, localError || error) : null)
  }

  return { ConfirmLive, DeleteConfirm, ClosePositionConfirm }
})
