// table — 面板里唯一的表格实现。
// 之前每张表各自决定 max-height，长表在小卡片里套一层横向滚动；现在把
// 高度、密度、最小宽度都做成参数，空态也留在表体里，表头不会消失。
define('components/table', ['components/primitives'], (primitives) => {
  const { Empty } = primitives

  function Table({ head = [], rows = [], empty, maxHeight = 340, dense, minWidth, caption }) {
    const cells = Array.isArray(rows) ? rows : []
    const hasRows = cells.length > 0
    const headCells = head.map((cell, i) => h('th', {
      key: i,
      scope: 'col',
      className: typeof cell === 'object' && cell && cell.num ? 'lbt-num' : undefined,
    }, typeof cell === 'string' ? cell : (cell?.label ?? '')))

    const body = hasRows
      ? h('tbody', null, cells)
      : h('tbody', null, h('tr', { className: 'lbt-tr-empty' }, h('td', { colSpan: Math.max(1, head.length) },
          h(Empty, null, empty || '暂无数据'))))

    return h('div', {
      className: 'lbt-table-wrap',
      style: maxHeight === null ? undefined : { maxHeight: typeof maxHeight === 'number' ? `${maxHeight}px` : maxHeight },
    },
    h('table', {
      className: `lbt-table${dense ? ' lbt-table-dense' : ''}`,
      style: minWidth ? { minWidth } : undefined,
    },
    caption ? h('caption', { className: 'lbt-table-caption' }, caption) : null,
    h('thead', null, h('tr', null, headCells)),
    body))
  }

  return { Table }
})
