define('components/KnowledgeWorkspace', ['core/locale'], ({ t }) => {
  const conditionLabels = {
    atPreplannedLevel: '价格已到达事先标记的关键位', orderFlowConfirms: '实际买卖行为与价格反应支持同一方向',
    eventRiskAcceptable: '已检查重要事件，风险在计划范围内', riskDefined: '已明确判断失效的位置和最大可接受亏损',
    breakoutWithTurnover: '成交活跃且放量突破前高', firstPullback: '突破后已出现第一次回落',
    closeAboveBreakout: '回落后收盘仍守住突破区', invalidationDefined: '已明确跌到哪里就放弃这笔交易',
  }
  const readableSource = source => source.split('\n').filter(line => !/^\s*@(title|symbol|effect|if)\s/.test(line)).join('\n').trim()
  const readableConditions = card => card.conditions?.length ? h('ul', null, ...card.conditions.map(rule =>
    h('li', { key: rule.key }, `${conditionLabels[rule.key] ?? rule.key}${rule.equals ? '' : '（要求不成立）'}`))) : null
  function KnowledgeWorkspace({ onAction }) {
    const [source, setSource] = React.useState('')
    const [result, setResult] = React.useState(null)
    const [busy, setBusy] = React.useState(false)
    const [revisionId, setRevisionId] = React.useState(null)
    const [pending, setPending] = React.useState([])
    const [inboxState, setInboxState] = React.useState('loading')
    async function refresh() {
      setInboxState('loading')
      try {
        const rows = (await onAction('knowledge-shared-inbox')).pending
        if (!Array.isArray(rows)) throw new Error('Invalid inbox')
        setPending(rows)
        setInboxState('ready')
      } catch { setInboxState('error') }
    }
    const [cards, setCards] = React.useState([])
    const [listError, setListError] = React.useState('')
    async function loadCards() {
      try { setCards((await onAction('knowledge-shared-list')).cards); setListError('') }
      catch { setListError('无法读取知识列表，请刷新重试。') }
    }
    React.useEffect(() => { refresh(); loadCards() }, [])
    async function withdraw(card) {
      if (!globalThis.confirm?.(`撤回「${card.title}」v${card.version}？历史记录仍会保留。`)) return
      setBusy(true)
      try {
        await onAction('knowledge-shared-withdraw', { id: card.id, version: card.version, confirm: 'WITHDRAW_SHARED_KNOWLEDGE' })
        await loadCards()
      } catch (error) { setListError(error?.message || '撤回失败。') }
      finally { setBusy(false) }
    }
    const groups = new Map()
    for (const card of cards) {
      if (!groups.has(card.id)) groups.set(card.id, [])
      groups.get(card.id).push(card)
    }
    const labels = { published: '已发布', withdrawn: '已撤回', superseded: '已被新版替换' }
    async function run(event, item) {
      event?.preventDefault()
      const text = item?.source ?? source
      if (busy || !text.trim()) return
      setBusy(true)
      setResult(null)
      try {
        const { candidate, readyForReview, warnings, revisions } = await onAction('knowledge-shared-preview', { source: text, revisionId: item ? null : revisionId })
        if (item) { setSource(text); setRevisionId(null) }
        setResult({ candidate, revisions, pendingId: item?.id, canAdd: readyForReview, message: warnings.join('；') || (readyForReview ? '已生成候选，尚未发布。' : '尚未形成可用规则。') })
      } catch (error) {
        setResult({ message: error?.message || '处理失败，请重试。' })
      } finally { setBusy(false) }
    }
    async function dismiss() {
      const pendingId = result?.pendingId
      if (busy || !pendingId || !globalThis.confirm?.('驳回这条候选？不会加入共享库。')) return
      setBusy(true)
      try {
        await onAction('knowledge-shared-dismiss', { pendingId, confirm: 'DISMISS_SHARED_KNOWLEDGE' })
        setPending(rows => rows.filter(row => row.id !== pendingId))
        setSource('')
        setResult({ message: '已驳回，未入库。' })
      } catch (error) { setResult({ ...result, message: error?.message || '驳回失败。' }) }
      finally { setBusy(false) }
    }
    async function add(previous) {
      if (busy || !result?.canAdd) return
      setBusy(true)
      try {
        const saved = await onAction('knowledge-shared-add', { source, pendingId: result.pendingId, confirm: 'ADD_SHARED_KNOWLEDGE', ...(previous ? { id: previous.id, version: previous.version } : {}) })
        setResult({ ...result, canAdd: false, message: saved.duplicate ? `相同规则已存在于 v${saved.version}（${labels[saved.state] ?? saved.state}），没有重复保存。` : previous ? '共享规则已更新。' : '已加入共享知识库。' })
        if (result.pendingId) setPending(rows => rows.filter(row => row.id !== result.pendingId))
        await loadCards()
      } catch (error) { setResult({ ...result, message: error?.message || '保存失败。' }) }
      finally { setBusy(false) }
    }
    return h('section', { className: 'lbt-knowledge', 'aria-label': '知识库' },
      h('div', { className: 'lbt-knowledge-inbox', 'aria-label': 'Agent 待确认结果' },
        h('h3', null, t('panel.advanced.inbox', 'Agent 待确认结果')),
        h('button', { type: 'button', onClick: refresh, disabled: busy || inboxState === 'loading' }, t('panel.advanced.reload', '刷新 Agent 结果')),
        inboxState === 'error' ? h('p', { role: 'alert', className: 'lbt-error lbx-full' }, t('panel.advanced.failed', '暂时无法读取 Agent 结果，请刷新重试。'))
          : inboxState === 'loading' || !pending.length ? h('p', { role: 'status', className: 'lbt-muted lbx-full' }, inboxState === 'loading' ? t('panel.advanced.loading', '正在读取…') : t('panel.advanced.none', '暂无待确认的结果。'))
          : pending.map(item => h('button', { type: 'button', key: item.id, disabled: busy, onClick: () => run(null, item) }, `${item.title} · ${item.symbol ?? '通用参考'}`))),
      h('form', { onSubmit: run },
        h('h3', null, t('panel.advanced.newRule', '整理知识')),
        h('p', null, t('panel.advanced.ruleHint', '先预览规则和适用条件，确认后才会加入共享库。')),
        h('textarea', { 'aria-label': '输入知识', placeholder: '输入知识或粘贴原文…', rows: 6, maxLength: 20000, value: source, disabled: busy,
          style: { width: '100%', boxSizing: 'border-box', resize: 'vertical' },
          onChange: event => { setSource(event.target.value); setResult(null) } }),
        h('button', { type: 'submit', className: 'lbt-btn', disabled: busy || !source.trim() }, busy ? '正在处理…' : '处理知识')),
      result && h('div', { className: 'lbt-knowledge-result', role: 'status' },
        result.candidate?.title && h('strong', null, result.candidate.title),
        result.candidate?.symbol && h('p', null, `${result.candidate.symbol} · ${result.candidate.effect === 'deny' ? '不建议提案' : '条件满足时建议提案'}`),
        result.candidate && h('div', null,
          h('h4', null, '策略说明与出处'),
          h('p', { style: { whiteSpace: 'pre-wrap' } }, readableSource(result.candidate.source) || '未附策略说明。'),
          h('h4', null, '使用时要核对的条件'),
          readableConditions(result.candidate),
          h('p', null, '这些是规则要求，不代表当前行情已满足。')),
        h('p', null, result.message),
        result.pendingId && h('button', { type: 'button', disabled: busy, onClick: dismiss }, '驳回候选'),
        result.canAdd && h('button', { type: 'button', className: 'lbt-btn', disabled: busy, onClick: () => add() }, '确认加入共享库'),
        result.canAdd && (result.revisions ?? []).map(previous => h('div', { key: previous.id },
          h('p', null, `将替换：${previous.title} v${previous.version} · ${previous.effect === 'deny' ? '不建议提案' : '条件满足时建议提案'}`),
          h('p', null, `原条件：${previous.conditions.map(rule => `${rule.key} = ${rule.equals ? '是' : '否'}（${rule.maxAgeMs / 1000} 秒）`).join('；')}`),
          h('button', { type: 'button', className: 'lbt-btn', disabled: busy, onClick: () => add(previous) }, '确认更新')))),
      h('section', { 'aria-label': '已有知识' },
        h('h4', null, '已有知识'),
        listError ? h('div', { role: 'alert' }, listError, h('button', { type: 'button', onClick: loadCards }, '重试')) : null,
        !listError && !groups.size ? h('p', null, '还没有已确认的知识。') : null,
        ...Array.from(groups, ([id, versions]) => {
          versions.sort((a, b) => b.version - a.version)
          const latest = versions[0]
          return h('details', { key: id, className: 'lbt-knowledge-entry' },
            h('summary', null, `${latest.title} · ${latest.symbol ?? '通用参考'} · v${latest.version} · ${labels[latest.state] ?? latest.state}`),
            ...versions.map((card, i) => h('details', { key: card.version, open: i === 0 ? true : undefined },
              h('summary', null, `v${card.version} · ${labels[card.state] ?? card.state} · ${new Date(card.updatedAt).toLocaleString()}`),
              h('pre', { style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, card.source.split('\n').filter(line => !/^\s*@(title|symbol|effect|if)\s/.test(line)).join('\n').trim() || '未附原文说明。'),
              h('h4', null, '使用时要核对的条件'),
              readableConditions(card),
              card.state === 'published' && h('div', null,
                h('button', { type: 'button', disabled: busy, onClick: () => { setSource(card.source); setRevisionId(card.id); setResult(null) } }, '载入输入框修订'),
                h('button', { type: 'button', disabled: busy, onClick: () => withdraw(card) }, '撤回此版本')))))
        })))
  }
  return { KnowledgeWorkspace }
})
