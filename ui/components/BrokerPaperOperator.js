// Human-operated Longbridge simulator: a proposal, review, and broker submission are separate.
define('components/BrokerPaperOperator', ['core/constants', 'components/primitives', 'core/locale'], (constants, primitives, { t }) => {
  const { POOL_LABEL, STATUS_LABEL, STATUS_TONE, TICKET_ORDER } = constants
  const { Badge } = primitives
  const initial = { pipeline: '', symbol: '', side: 'Buy', quantity: '', price: '', thesis: '', confidence: '', evidenceIds: '' }
  const statusLabel = status => status === 'used' ? '票据已使用 · 不代表成交' : STATUS_LABEL[status] || status || '状态未知'
  const direction = side => side === 'Buy' ? '买入' : side === 'Sell' ? '卖出' : '—'
  const ticketDetails = row => `${row.pipeline} · ${row.symbol} · ${direction(row.side)} ${row.quantity} 股 · ${row.orderType} @ ${row.price}`

  function field(label, input, full = false) {
    return h('label', { className: `lbt-field${full ? ' lbt-field-full' : ''}` },
      h('span', { className: 'lbt-field-label' }, label), input)
  }

  function BrokerPaperOperator({ pipelines = [], tickets = [], busy, onAction, local = false, focusedId, blocked, selectedPipeline, onAdjust }) {
    const rank = row => (TICKET_ORDER[row.status] ?? 9) * 2 + Number(row.pipeline !== selectedPipeline)
    const sorted = tickets.filter(x=>!focusedId || x.id === focusedId).sort((a,b) => rank(a) - rank(b))
    const sent = React.useRef(new Set())
    const venue = local ? '本地模拟' : '长桥模拟盘'
    const prefix = local ? 'local-paper' : 'broker-paper'
    const title = `${venue}人工票据`
    const ticketsTitle = `可在本面板处理的${local ? '本地模拟' : '长桥模拟'}票据`
    const [values, setValues] = React.useState(initial)
    const [error, setError] = React.useState(null)
    const [receipt, setReceipt] = React.useState(null)
    const pipeline = pipelines.find(row => row.id === values.pipeline) || (values.pipeline === '' && pipelines.length === 1 ? pipelines[0] : null)
    const symbols = pipeline?.symbols || []
    const symbol = symbols.includes(values.symbol) ? values.symbol : (values.symbol === '' && symbols.length === 1 ? symbols[0] : '')

    async function act(action, body) {
      const executing = action.endsWith('-execute')
      if (busy || (blocked && !action.endsWith('-preflight'))) return
      if (executing) {
        if (sent.current.has(body.ticketId)) return
        sent.current.add(body.ticketId)
      }
      setError(null)
      setReceipt(null)
      try {
        const result = await onAction(action, body)
        if (result) setReceipt(result)
        else {
          if (executing) sent.current.delete(body.ticketId)
          setError(t('panel.operator.refresh', '请刷新并检查票据和委托状态。'))
        }
        return result
      } catch (err) {
        setError(err.message)
        return null
      }
    }

    const propose = async event => {
      event.preventDefault()
      if (busy) return
      const quantity = Number(values.quantity)
      const price = Number(values.price)
      const confidence = Number(values.confidence)
      const thesis = values.thesis.trim()
      const evidenceIds = values.evidenceIds.split(/[\s,，、]+/).filter(Boolean)
      setReceipt(null)
      if (!pipeline || !symbol || !['Buy', 'Sell'].includes(values.side) || !Number.isSafeInteger(quantity) || quantity < 1
        || !Number.isFinite(price) || price <= 0 || !thesis || thesis.length > 800
        || !values.confidence.trim() || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
        setError('请选择可用的管线、标的及方向，并填写正整数股数、正数限价、提案理由（不超过 800 字）和 0–1 的置信度。')
        return
      }
      if (evidenceIds.length > 20 || new Set(evidenceIds).size !== evidenceIds.length || !evidenceIds.every(id => /^E\d{6,}$/.test(id))) {
        setError('证据编号可留空，或填写不超过 20 个不重复的编号（例如 E000001）。')
        return
      }
      if (await act(`${prefix}-propose`, { pipeline: pipeline.id, symbol, side: values.side, quantity, orderType: 'LO', price, thesis, confidence, evidenceIds })) {
        setValues({ ...initial, pipeline: pipeline.id, symbol, side: values.side })
      }
    }

    const change = name => event => {
      const value = event.target.value
      setValues(prior => ({ ...prior, [name]: value, ...(name === 'pipeline' ? { symbol: '' } : {}) }))
      setError(null)
    }
    const select = (name, value, options, disabled = busy) => h('select', { name, value, onChange: change(name), disabled, required: true, className: 'lbt-sel' }, options)
    const input = (name, extra, type = 'input') => h(type, {
      name, value: values[name], onChange: change(name), disabled: busy, required: true,
      className: type === 'textarea' ? 'lbt-textarea' : 'lbt-input', ...extra,
    })
    const option = (value, label = value) => h('option', { key: value, value, disabled: value === '' }, label)

    return h('section', { className: 'lbt-operator lbt-pilots', 'aria-label': title },
      h('header', { className: 'lbt-pilot-head' },
        h('div', null, h('h3', null, title), h('p', null, local ? '仅写入本地模拟账本，不连接券商；提案、审核、执行各自独立。' : '由长桥模拟账户撮合，不动用真实资金；仅限人工提案、审核和提交，不会自动下单。')),
        h(Badge, { tone: 'neutral' }, venue)),
      focusedId ? null : pipelines.length ? h('details', { className: 'lbx-manual' },
        h('summary', null, t('panel.advanced.manual', '手动填写限价提案')),
        h('form', { className: 'lbt-operator-form', onSubmit: propose },
        field('管线', select('pipeline', pipeline?.id || '', [option('', '选择管线'), ...pipelines.map(row => option(row.id,
          [row.name || row.id, POOL_LABEL[row.pool] || row.pool].filter(Boolean).join(' · ')))])),
        field('标的', select('symbol', symbol, [option('', '选择白名单标的'), ...symbols.map(value => option(value))], busy || !pipeline)),
        field('方向', select('side', values.side, [option('Buy', '买入'), option('Sell', '卖出')])),
        field('数量（股）', input('quantity', { type: 'number', min: 1, step: 1 })),
        field('限价（LO）', input('price', { type: 'number', min: 0, step: 'any' })),
        field('置信度（0–1）', input('confidence', { type: 'number', min: 0, max: 1, step: 'any' })),
        field('证据编号（选填，逗号或空格分隔）', input('evidenceIds', { type: 'text', required: false, placeholder: 'E000001, E000002' })),
        field('提案理由', input('thesis', { maxLength: 800, rows: 2 }, 'textarea'), true),
        h('div', { className: 'lbt-operator-submit lbt-field-full' }, h('button', {
          type: 'submit', className: 'lbt-btn lbt-btn-primary', disabled: blocked || busy || !pipeline || !symbol,
        }, local ? '创建本地模拟限价提案' : '创建长桥模拟限价提案'))))
        : h('p', { className: 'lbt-muted lbt-pilot-error' }, local ? '暂无合资格的普通管线。已有团队接管或试点的管线，请使用对应的团队入口。' : '没有合资格的管线。请启用不属于本地试点的专用管线并配置标的白名单；本地试点保留的标的不可用于长桥模拟盘。'),
      error ? h('p', { className: 'lbt-banner lbt-error lbt-pilot-error', role: 'alert' }, error) : null,
      receipt ? h('p', { className: 'lbt-operator-receipt', role: 'status' },
        receipt.readOnly && receipt.checksPassed && receipt.authorized === false && receipt.submitted === false
          ? `票据 ${receipt.ticketId}：只读预检通过。未授权、未提交；提交时仍需重新检查。`
          : `票据 ${receipt.ticketId || '—'}：${statusLabel(receipt.status)}。请在${local ? '本地模拟委托' : '券商委托'}中确认实际状态。`) : null,
      h('section', { className: 'lbt-operator-tickets', 'aria-label': ticketsTitle },
        h('h4', null, ticketsTitle),
        h('p', { className:'lbt-muted' }, t('panel.operator.steps', '审核会尝试批准提案，不会下单。批准后仍需单独确认执行；只读预检不代表成交。')),
        onAdjust && sorted.length ? h('button', { type:'button', className:'lbt-btn', disabled: busy, onClick: () => onAdjust() }, t('panel.operator.adjust', '请 Agent 调整（草稿）')) : null,
        sorted.length ? sorted.map(row => h('div', { className: 'lbt-operator-ticket', key: row.id },
          h('div', null, h('strong', null, row.id), ` · ${ticketDetails(row)}`),
          h('div', { className: 'lbt-pilot-actions' },
            h(Badge, { tone: STATUS_TONE[row.status] || 'neutral' }, statusLabel(row.status)),
            row.status === 'approved' && row.preflightAvailable === true ? h('button', {
              type: 'button', className: 'lbt-btn', disabled: busy, 'aria-label': `只读预检 ${row.id}`,
              onClick: () => !busy && act('broker-paper-preflight', { ticketId: row.id, pipeline: row.pipeline }),
            }, '只读预检') : null,
            row.status === 'proposed' ? h('button', {
              type: 'button', className: 'lbt-btn', disabled: busy || blocked, 'aria-label': `审核模拟票据 ${row.id}`,
              onClick: () => !busy && !blocked && window.confirm(`${row.id} · ${ticketDetails(row)}\n${t('panel.operator.approve', '确认审核并申请通过这笔提案？此步不下单。')}`) && act(`${prefix}-review`, { ticketId: row.id, ...(local ? { pipeline:row.pipeline, decision:'approve' } : {}) }),
            }, t('panel.operator.review', '审核模拟票据并申请通过')) : row.status === 'approved' && sent.current.has(row.id)
              ? h('span', { role:'status' }, t('panel.operator.verify', '已尝试执行，请核对委托，勿重复提交。'))
              : row.status === 'approved' ? h('button', {
              type: 'button', className: 'lbt-btn lbt-btn-primary', disabled: busy || blocked, 'aria-label': `${local ? '执行本地模拟票据' : '提交至长桥模拟盘'} ${row.id}`,
              onClick: () => {
                if (!busy && window.confirm(`将票据 ${row.id} 执行至${venue}？\n${ticketDetails(row)}\n${local ? '仅写入本地账本，不连接券商。' : '仅发送模拟限价委托，不动用真实资金。'}`)) {
                  return act(`${prefix}-execute`, { ticketId: row.id, ...(local ? {pipeline:row.pipeline} : {}) })
                }
              },
            }, local ? '执行本地模拟票据' : '提交至长桥模拟盘') : null))) : h('p', { className: 'lbt-muted' }, '暂无人工票据。')))
  }

  return { BrokerPaperOperator }
})
