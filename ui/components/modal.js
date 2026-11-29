// modal — 所有弹窗共用的壳：遮罩、卡片、标题行、动作行、焦点陷阱。
// 以前四个弹窗各写一份 .lbt-modal 标记，改一处要改四遍；现在只在这里改。
// heading / headerActions 让「管线详情」这种富表头也能复用同一个壳。
define('components/modal', ['core/hooks'], (hooks) => {
  const { useFocusTrap } = hooks

  function Modal({
    title, heading, description, headerActions,
    tone, wide, label, active = true, busy, onClose, footer, children,
  }) {
    const ref = useFocusTrap(active)
    const classes = ['lbt-modal']
    if (tone) classes.push(`lbt-modal-${tone}`)
    const titleNode = heading || (title ? h('h3', null, title) : null)
    const closeButton = onClose
      ? h('button', {
          type: 'button',
          className: 'lbt-icon-btn',
          onClick: onClose,
          disabled: Boolean(busy),
          'aria-label': '关闭',
          title: '关闭',
        }, '×')
      : null

    return h('div', {
      ref,
      className: classes.join(' '),
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': label || (typeof title === 'string' ? title : undefined),
    },
    h('div', { className: `lbt-modal-card${wide ? ' lbt-modal-wide' : ''}` },
      titleNode || closeButton || headerActions
        ? h('header', { className: 'lbt-modal-head' },
            h('div', { className: 'lbt-modal-heading' },
              titleNode,
              description ? h('p', { className: 'lbt-modal-desc' }, description) : null),
            h('div', { className: 'lbt-modal-head-actions' }, headerActions, closeButton))
        : null,
      h('div', { className: 'lbt-modal-body' }, children),
      footer ? h('div', { className: 'lbt-modal-actions' }, footer) : null))
  }

  /** 弹窗底部的次要按钮。 */
  function CancelButton({ busy, onClick, children }) {
    return h('button', { type: 'button', className: 'lbt-btn', onClick, disabled: Boolean(busy) }, children)
  }

  return { Modal, CancelButton }
})
