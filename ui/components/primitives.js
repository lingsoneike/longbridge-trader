// primitives — 跨视图复用的展示件。
// 只依赖 React/h，不读数据、不发请求：改样式改这里，改内容改 views/**。
define('components/primitives', [], () => {
  /**
   * 卡片：标题 / 说明 / 右上角动作 / 内容。
   * flush 让表格贴边（省掉内边距），tone 给卡片一条左侧色条强调优先级。
   */
  function Card({ title, hint, actions, children, flush, tone, className }) {
    const classes = ['lbt-card']
    if (flush) classes.push('lbt-card-flush')
    if (tone) classes.push(`lbt-card-${tone}`)
    if (className) classes.push(className)
    return h('section', { className: classes.join(' ') },
      title || actions
        ? h('header', { className: 'lbt-card-head' },
            h('div', { className: 'lbt-card-title' },
              title ? h('h3', null, title) : null,
              hint ? h('span', { className: 'lbt-card-hint' }, hint) : null),
            actions ? h('div', { className: 'lbt-card-actions' }, actions) : null)
        : null,
      h('div', { className: 'lbt-card-body' }, children))
  }

  /** 一列卡片的分组标题，用来解释「这一列是干什么的」。 */
  function Section({ title, hint, actions, children }) {
    return h('section', { className: 'lbt-section' },
      h('header', { className: 'lbt-section-head' },
        h('h2', { className: 'lbt-section-title' }, title),
        hint ? h('span', { className: 'lbt-section-hint' }, hint) : null,
        actions ? h('div', { className: 'lbt-section-actions' }, actions) : null),
      children)
  }

  // Host React builds differ; useId/cloneElement are not guaranteed. A stable
  // hash of the visible label is enough to tie label↔control for a11y.
  function fieldId(label) {
    let hash = 0
    const text = String(label || '')
    for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) | 0
    return `lbt-field-${Math.abs(hash).toString(36)}`
  }

  function Field({ label, hint, full, children }) {
    // Associate the visible label with the control. The settings form previously
    // used a bare <span>, so screen readers announced the inputs as unlabelled.
    const id = fieldId(label)
    const control = typeof React.isValidElement === 'function' && React.isValidElement(children)
      && typeof React.cloneElement === 'function'
      ? React.cloneElement(children, { id })
      : children
    return h('div', { className: `lbt-field${full ? ' lbt-field-full' : ''}` },
      h('label', { className: 'lbt-field-label', htmlFor: id }, label),
      control,
      hint ? h('span', { className: 'lbt-field-hint' }, hint) : null)
  }

  function Badge({ tone = 'neutral', children, title }) {
    return h('span', { className: `lbt-badge lbt-badge-${tone}`, title }, children)
  }

  /**
   * 空态：说明「为什么是空的」+ 下一步该做什么。children 当说明文字，
   * hint 当补充，action 放一个按钮。
   */
  function Empty({ children, hint, action }) {
    return h('div', { className: 'lbt-empty-block' },
      h('p', { className: 'lbt-empty' }, children),
      hint ? h('p', { className: 'lbt-empty-hint' }, hint) : null,
      action ? h('div', { className: 'lbt-empty-action' }, action) : null)
  }

  function Stat({ label, value, hint, tone, children }) {
    return h('div', { className: `lbt-stat${tone ? ` lbt-stat-${tone}` : ''}` },
      h('span', { className: 'lbt-stat-label' }, label),
      h('strong', { className: `lbt-stat-value${tone && tone !== 'brand' ? ` lbt-${tone}` : ''}` }, value),
      children,
      hint ? h('span', { className: 'lbt-stat-hint' }, hint) : null)
  }

  function Meter({ value, max, label }) {
    const total = Number(max)
    const used = Number(value)
    const ratio = Number.isFinite(total) && total > 0 && Number.isFinite(used) ? Math.max(0, Math.min(1, used / total)) : 0
    const level = ratio >= 1 ? 'danger' : ratio >= 0.8 ? 'warn' : 'ok'
    return h('span', {
      className: 'lbt-meter',
      role: 'progressbar',
      'aria-label': label,
      'aria-valuemin': '0',
      'aria-valuemax': Number.isFinite(total) ? String(total) : '0',
      'aria-valuenow': Number.isFinite(used) ? String(used) : '0',
    }, h('span', { className: `lbt-meter-fill lbt-meter-${level}`, style: { width: `${Math.round(ratio * 100)}%` } }))
  }

  /** 一行小工具条：左说明右按钮，用于卡片内部的操作行。 */
  function Inline({ children, className }) {
    return h('div', { className: `lbt-inline${className ? ` ${className}` : ''}` }, children)
  }

  return { Card, Section, fieldId, Field, Badge, Empty, Stat, Meter, Inline }
})
