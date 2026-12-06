// PipelineDetailModal — components/PipelineDetailModal
define('components/PipelineDetailModal', ['core/locale', 'core/format', 'core/constants', 'components/primitives', 'components/table', 'components/modal'], (locale, format, constants, primitives, table, modal) => {
const { t, EN_PANEL } = locale
const { money, num, percent, pct, parseSymbols, timeText, pnlTone } = format
const { POOL_LABEL, CAP_FIELDS, KIND_LABEL, RISK_LABEL, CURRENCIES, DEFAULT_CAPS } = constants
const { Card, Field, Badge, Empty, Stat, Meter } = primitives
const { Table } = table
const { Modal } = modal
  function KnowledgeReferences({ pipeline, onAction }) {
    const [data, setData] = React.useState(null)
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState('')
    async function run(operation, row) {
      setBusy(true)
      setError('')
      try {
        if (row) await onAction(`knowledge-reference-${operation}`, { pipeline, id: row.id, version: row.version, confirm: 'CHANGE_KNOWLEDGE_REFERENCE' })
        setData(await onAction('knowledge-reference-list', { pipeline }))
      } catch (e) { setError(e?.message || '无法更新知识引用。') }
      finally { setBusy(false) }
    }
    const states = { published: '可读取', superseded: '已被替换', withdrawn: '已撤回', missing: '找不到版本', 'not-applicable': '不符合白名单' }
    return h(Card, { title: '策略知识版本' },
      h('p', null, '选中知识后自动使用最新已发布内容；撤回即停。引用不授予交易权限。'),
      h('button', { className: 'lbt-btn', type: 'button', disabled: busy, onClick: () => run('list') }, '读取知识版本'),
      error && h('p', { role: 'alert' }, error),
      data && h('div', null,
        h('h4', null, '当前引用'),
        !data.references.length && h('p', null, '尚未引用知识。'),
        ...data.references.map(row => h('div', { key: row.id }, `${row.card?.title ?? row.id} · v${row.version} · ${states[row.state] ?? row.state} `,
          h('button', { className: 'lbt-btn', type: 'button', disabled: busy, onClick: () => run('remove', row) }, '移除此引用'))),
        h('h4', null, '可选版本'),
        ...data.available.filter(row => !data.references.some(ref => ref.id === row.id && ref.version === row.version)).map(row =>
          h('div', { key: row.id }, `${row.title} · ${row.symbol ?? '通用参考'} · v${row.version} `,
            h('button', { className: 'lbt-btn', type: 'button', disabled: busy, onClick: () => run('pin', row) }, '确认引用此版本')))))
  }
  function AgentPolicy({ pipeline, onAction }) {
    const [policy, setPolicy] = React.useState(null)
    const [busy, setBusy] = React.useState(false)
    const [message, setMessage] = React.useState('')
    const labels = { inspect: '查询', evidence: '证据登记', manage: '管理申请', propose: '提案', trade: '逐笔交易申请', 'paper-direct': '模拟盘直授权', knowledge: '知识库候选卡与试跑' }
    async function run(save) {
      setBusy(true)
      setMessage('')
      try {
        const result = await onAction(`pipeline-agent-policy-${save ? 'save' : 'get'}`, {
          pipeline, ...(save ? { policy, confirm: 'SAVE_PIPELINE_AGENT_POLICY' } : {}),
        })
        setPolicy(result.policy)
        if (save) setMessage('已保存，旧绑定已撤销。')
      } catch (error) { setMessage(error?.message || '无法更新授权策略。') }
      finally { setBusy(false) }
    }
    return h(Card, { title: 'Agent 授权策略' },
      h('p', null, '策略随管线保存，不自动授予任何身份。保存会撤销现有绑定。'),
      h('button', { type: 'button', disabled: busy, onClick: () => run(false) }, '读取策略'),
      policy && h('fieldset', { disabled: busy },
        ...Object.entries(labels).map(([permission, label]) => h('label', { key: permission },
          h('input', { type: 'checkbox', checked: policy.permissions.includes(permission), onChange: event => {
            const checked = event.target.checked
            setPolicy(prev => ({ ...prev, permissions: checked ? [...prev.permissions, permission] : prev.permissions.filter(p => p !== permission) }))
          } }), label)),
        h('p', null, '已确认的绑定不按时间到期。撤销、换队、切换模式或重启后需要重新配对。'),
        h('button', { type: 'button',
          onClick: () => run(true) }, '确认保存并撤销旧绑定')),
      message && h('p', { role: 'status' }, message))
  }
  function PipelineDetailModal({ onPolicyAction, detail, busy, error, brief, active = true, onClose, onToggle, onSaveCaps, onSaveSymbols, onCrewOpen, onCrewCreate, onCrewRotate, onCrewClose }) {
    const data = detail?.data || null
    const pipeline = data?.pipeline || null
    const [caps, setCaps] = React.useState(null)
    const [symbolsText, setSymbolsText] = React.useState('')

    React.useEffect(() => {
      if (pipeline) {
        setCaps({ ...pipeline.caps })
        setSymbolsText((pipeline.symbols || []).join(' '))
      }
    }, [pipeline?.id, pipeline?.updatedAt])

    if (!pipeline) {
      return h(Modal, { title: '管线详情', wide: true, onClose, busy },
        h(Empty, null, error ? `读取失败：${error}` : '正在读取…'))
    }

    const used = (pipeline.exposure.marketValue || 0) + (pipeline.exposure.restingNotional || 0)
    const remaining = (pipeline.caps.maxNotional || 0) - used
    const symbols = pipeline.symbols || []
    const shownSymbols = symbols.slice(0, 24)
    const ledger = data?.ledger || null
    const attribution = data?.attribution || null
    const trades = data?.trades || []
    const timeline = data?.timeline || []
    const decisions = data?.decisions || []

    return h(Modal, {
      wide: true,
      label: `管线 ${pipeline.id}`,
      busy,
      onClose,
      heading: h('div', { className: 'lbt-detail-heading' },
        h('h3', null, `${pipeline.name}（${pipeline.id}）`),
        h('div', { className: 'lbt-badges' },
          h(Badge, { tone: 'neutral' }, pipeline.poolLabel),
          h(Badge, { tone: 'neutral' }, `${KIND_LABEL[pipeline.kind] || pipeline.kind} · ${RISK_LABEL[pipeline.riskLevel] || pipeline.riskLevel}`),
          h(Badge, { tone: pipeline.enabled ? 'ok' : 'danger' }, pipeline.enabled ? '启用中' : '已停用'))),
      headerActions: h('button', {
        type: 'button',
        className: 'lbt-btn lbt-btn-sm',
        disabled: busy,
        onClick: () => onToggle(pipeline.id, !pipeline.enabled),
      }, pipeline.enabled ? '停用这条线' : '启用这条线'),
    },

        onPolicyAction && h(KnowledgeReferences, { key: `knowledge:${pipeline.id}`, pipeline: pipeline.id, onAction: onPolicyAction }),
        onPolicyAction && h(AgentPolicy, { key: pipeline.id, pipeline: pipeline.id, onAction: onPolicyAction }),
        h('dl', { className: 'lbt-kv' },
          h('dt', null, '方向'), h('dd', null, pipeline.direction),
          h('dt', null, '资金'), h('dd', null, pipeline.capitalText || (pipeline.capital ? `${num(pipeline.capital.amount, 0)} ${pipeline.capital.currency}` : '—')),
          h('dt', null, '团队'), h('dd', null,
            pipeline.crew
              ? `${pipeline.crew.name || pipeline.crew.id}（${pipeline.crew.id}，${pipeline.crew.enabled ? '启用' : '已停用'}）`
              : (pipeline.crewRequired ? '这条线要求团队操作，但还没有团队' : '还没有团队')),
          h('dt', null, '币种 / 市场'), h('dd', null, `${pipeline.currency} · ${(pipeline.markets || []).join(' / ')}`),
          h('dt', null, '白名单'), h('dd', null, `${symbols.length} 个`),
          h('dt', null, '已用 / 总额度'), h('dd', null, `${money(pipeline.currency, used)} / ${money(pipeline.currency, pipeline.caps.maxNotional)}`),
          h('dt', null, '其中挂单'), h('dd', null, money(pipeline.currency, pipeline.exposure.restingNotional)),
          h('dt', null, '剩余可买'), h('dd', { className: remaining < 0 ? 'lbt-down' : remaining === 0 ? 'lbt-warn' : '' }, money(pipeline.currency, remaining)),
          h('dt', null, '今日笔数'), h('dd', null, `${pipeline.daily.count} / ${pipeline.caps.maxDailyOrders}`),
          h('dt', null, '今日名义'), h('dd', null, `${num(pipeline.daily.notional, 0)} / ${num(pipeline.caps.maxDailyNotional, 0)}`),
          h('dt', null, '持仓数'), h('dd', null, `${(data.positions || []).length} / ${pipeline.caps.maxPositions}`),
          h('dt', null, '在途票据'), h('dd', null, `${data.pending?.count ?? 0} 张${(data.pending?.notional || 0) > 0 ? `（${num(data.pending.notional, 0)}）` : ''}`),
          h('dt', null, '备注'), h('dd', null, pipeline.note || '—')),

        h('div', { className: 'lbt-chips' },
          shownSymbols.map((symbol) => h('span', { key: symbol, className: 'lbt-chip' }, symbol)),
          symbols.length > shownSymbols.length ? h('span', { className: 'lbt-chip' }, `等 ${symbols.length} 个`) : null,
          symbols.length === 0 ? h('span', { className: 'lbt-muted' }, '白名单为空：这条管线会拒绝一切下单') : null),

        h('hr', { className: 'lbt-hr' }),
        h('h4', { className: 'lbt-subhead' }, '这条线的持仓'),
        h(Table, {
          head: [{ label: '标的' }, { label: '数量', num: true }, { label: '成本', num: true }, { label: '现价', num: true }, { label: '市值', num: true }, { label: '浮盈亏', num: true }],
          rows: (data.positions || []).map((row) =>
            h('tr', { key: row.symbol },
              h('td', null, row.symbol),
              h('td', { className: 'lbt-num' }, num(row.quantity, 0)),
              h('td', { className: 'lbt-num' }, num(row.avgCost, 3)),
              h('td', { className: 'lbt-num' }, num(row.lastPrice, 3)),
              h('td', { className: 'lbt-num' }, money(pipeline.currency, row.marketValue)),
              h('td', { className: `lbt-num ${pnlTone(row.unrealizedPnl)}` }, `${num(row.unrealizedPnl, 2)} ${pipeline.currency}`))),
          empty: '这条线还没有持仓',
        }),

        h('h4', { className: 'lbt-subhead' }, '这条线的挂单'),
        h(Table, {
          head: [{ label: '单号' }, { label: '标的' }, { label: '方向' }, { label: '数量', num: true }, { label: '限价', num: true }, { label: '名义', num: true }],
          rows: (data.resting || []).map((row) =>
            h('tr', { key: row.id },
              h('td', { className: 'lbt-mono' }, row.id),
              h('td', null, row.symbol),
              h('td', null, row.side === 'Sell' ? '卖出' : '买入'),
              h('td', { className: 'lbt-num' }, num(row.quantity, 0)),
              h('td', { className: 'lbt-num' }, num(row.limitPrice, 3)),
              h('td', { className: 'lbt-num' }, num(row.notional, 0)))),
          empty: '这条线没有未成交挂单',
        }),

        h('hr', { className: 'lbt-hr' }),
        h('h4', { className: 'lbt-subhead' }, '这条线改过什么（人做的决定）'),
        decisions.length
          ? h(Table, {
              head: [{ label: '时间' }, { label: '动作' }, { label: '说明' }],
              rows: decisions.map((row, i) =>
                h('tr', { key: i },
                  h('td', null, timeText(row.at)),
                  h('td', null, row.action || '—'),
                  h('td', null, row.note || '—'))),
            })
          : h(Empty, null, '还没有调整记录'),
        h('h4', { className: 'lbt-subhead' }, '这条线自己的功课'),
        attribution
          ? h('dl', { className: 'lbt-kv' },
              h('dt', null, '自己登记的证据'), h('dd', null, `${attribution.evidence} 条`),
              h('dt', null, '全账户证据'), h('dd', null, `${attribution.evidenceGlobal} 条（所有线都能用）`),
              h('dt', null, '自己的预判'),
              h('dd', null, `${attribution.forecast.settled} 条已结算` +
                (attribution.forecast.hitRate === null ? '' : `，命中 ${pct(attribution.forecast.hitRate)}`)),
              h('dt', null, '预判 Brier'), h('dd', null, attribution.forecast.brier === null ? '—' : String(attribution.forecast.brier)))
          : h(Empty, null, '还没有这条线的功课记录'),
        h('h4', { className: 'lbt-subhead' }, '盈亏（这条线的成交算出来的）'),
        ledger
          ? h('dl', { className: 'lbt-kv' },
              h('dt', null, '成交笔数'), h('dd', null, `${ledger.fills} 笔`),
              h('dt', null, '已平仓'), h('dd', null, `${ledger.closes} 笔（${ledger.wins} 胜 / ${ledger.losses} 负）`),
              h('dt', null, '胜率'), h('dd', null, ledger.winRate === null ? '—' : pct(ledger.winRate)),
              h('dt', null, '已实现盈亏'), h('dd', { className: pnlTone(ledger.realized) }, money(pipeline.currency, ledger.realized)),
              h('dt', null, '佣金'), h('dd', null, money(pipeline.currency, ledger.commission)),
              h('dt', null, '平均持有'), h('dd', null, ledger.avgHoldDays === null ? '—' : `${ledger.avgHoldDays.toFixed(1)} 天`),
              h('dt', null, '最好一笔'), h('dd', { className: 'lbt-up' },
                ledger.best ? `${ledger.best.symbol} +${num(ledger.best.realized, 2)}` : '—'),
              h('dt', null, '最差一笔'), h('dd', { className: 'lbt-down' },
                ledger.worst ? `${ledger.worst.symbol} ${num(ledger.worst.realized, 2)}` : '—'))
          : null,
        h('h4', { className: 'lbt-subhead' }, `交易日志（最近 ${trades.length} 笔，最新在前）`),
        h(Table, {
          head: [
            { label: '时间' }, { label: '单号' }, { label: '标的' }, { label: '方向' }, { label: '数量', num: true },
            { label: '成交价', num: true }, { label: '名义', num: true }, { label: '佣金', num: true },
            { label: '已实现', num: true }, { label: '账本' },
          ],
          rows: trades.map((row) =>
            h('tr', { key: row.id },
              h('td', null, timeText(row.at)),
              h('td', { className: 'lbt-muted' }, row.id),
              h('td', null, row.symbol),
              h('td', null, row.side === 'Sell' ? '卖出' : '买入'),
              h('td', { className: 'lbt-num' }, num(row.quantity, 0)),
              h('td', { className: 'lbt-num' }, num(row.price, 3)),
              h('td', { className: 'lbt-num' }, money(pipeline.currency, row.notional)),
              h('td', { className: 'lbt-num' }, num(row.commission, 2)),
              h('td', { className: `lbt-num ${pnlTone(row.realized)}` }, row.realized === null || row.realized === undefined ? '—' : `${num(row.realized, 2)} ${pipeline.currency}`),
              h('td', { className: 'lbt-muted' }, row.book === 'shadow' ? '影子单' : '模拟盘'))),
          empty: '这条线还没有成交：等它自己的团队下过单才有日志',
        }),

        h('hr', { className: 'lbt-hr' }),
        h('h4', { className: 'lbt-subhead' }, '这条线的团队'),
        pipeline.crew
          ? h('div', { className: 'lbt-card-actions' },
              h('button', {
                type: 'button',
                className: 'lbt-btn lbt-btn-sm',
                disabled: busy,
                onClick: () => onCrewOpen(pipeline.id),
              }, t('panel.crew.prompt', '看提示词')),
              h('button', {
                type: 'button',
                className: 'lbt-btn lbt-btn-sm',
                disabled: busy,
                onClick: () => onCrewRotate(pipeline.crew.id),
              }, t('panel.crew.rotate', '轮换凭证')),
              h('button', {
                type: 'button',
                className: 'lbt-btn lbt-btn-sm lbt-btn-danger',
                disabled: busy,
                onClick: () => (pipeline.crew.enabled ? onCrewClose(pipeline.crew.id) : onCrewCreate(pipeline.id)),
              }, pipeline.crew.enabled ? t('panel.crew.close', '关闭团队') : t('panel.crew.reopen', '重新打开')))
          : h('p', { className: 'lbt-muted' },
              '还没有团队。开团队会生成一个只对这条管线有效的凭证（crew=…）和一段可直接粘贴的提示词；把它交给一个 subagent，就是这条线自己的研究员 + 交易员 + 审核 + 执行。'),
        pipeline.crew
          ? null
          : h('div', { className: 'lbt-modal-actions' },
              h('button', {
                type: 'button',
                className: 'lbt-btn lbt-btn-primary',
                disabled: busy,
                onClick: () => onCrewCreate(pipeline.id),
              }, busy ? t('panel.action.creating', '开通中…') : t('panel.crew.open', '开团队'))),
        brief
          ? h('div', null,
              h('p', { className: 'lbt-muted' }, '把下面这段原样交给一个 subagent（它会拿到这条线的范围）：'),
              h('textarea', {
                className: 'lbt-textarea lbt-brief',
                readOnly: true,
                rows: 12,
                value: brief,
                'aria-label': '团队提示词',
              }))
          : null,

        h('hr', { className: 'lbt-hr' }),
        h('h4', { className: 'lbt-subhead' }, '改上限（要过确认）'),
        h('div', { className: 'lbt-form' },
          CAP_FIELDS.map(([key, label]) =>
            h(Field, { key, label },
              h('input', {
                className: 'lbt-input',
                type: 'number',
                min: 1,
                value: caps ? caps[key] : '',
                'aria-label': `${pipeline.id} ${label}`,
                onChange: (event) => setCaps((prev) => ({ ...(prev || pipeline.caps), [key]: event.target.value })),
              })))),
        h('div', { className: 'lbt-modal-actions' },
          h('button', {
            type: 'button',
            className: 'lbt-btn lbt-btn-primary',
            disabled: busy || !caps,
            onClick: () => onSaveCaps(
              pipeline.id,
              Object.fromEntries(CAP_FIELDS.map(([key]) => [key, Number(caps?.[key])])),
            ),
          }, busy ? t('panel.action.saving', '保存中…') : t('panel.action.save', '保存上限'))),
        h('p', { className: 'lbt-muted' },
          '收紧上限不会强平已有持仓，只是新的买单被拦；停用后这条线的提案和执行都会被拒（PIPELINE_DISABLED）。'),

        h('hr', { className: 'lbt-hr' }),
        h('h4', { className: 'lbt-subhead' }, '改白名单（要过确认）'),
        h('p', { className: 'lbt-muted' },
          '只有这里写进去的标的能买；留空等于冻结这条线（一切下单都会被拒）。移出白名单的持仓只能卖不能买。用空格、逗号或换行分隔。'),
        h('textarea', {
          className: 'lbt-textarea',
          rows: 3,
          value: symbolsText,
          'aria-label': `${pipeline.id} 白名单`,
          placeholder: '例如 700.HK 9988.HK 2801.HK',
          onChange: (event) => setSymbolsText(event.target.value),
        }),
        h('div', { className: 'lbt-modal-actions' },
          h('button', {
            type: 'button',
            className: 'lbt-btn lbt-btn-primary',
            disabled: busy,
            onClick: () => onSaveSymbols(pipeline.id, symbolsText),
          }, busy ? t('panel.action.saving', '保存中…') : t('panel.action.save', '保存白名单'))),

        timeline.length
          ? h('div', null,
              h('h4', { className: 'lbt-subhead' }, '策略迭代 / 方向调整'),
              h(Table, {
                head: [{ label: '时间' }, { label: '动作' }, { label: '改了什么' }, { label: '来源' }],
                rows: timeline.map((row, i) =>
                  h('tr', { key: i },
                    h('td', null, timeText(row.at)),
                    h('td', null, row.kind === 'crew' ? `团队·${row.label}` : row.label),
                    h('td', null, (row.changes || []).length
                      ? row.changes.map((change) => `${change.label} ${change.from} → ${change.to}`).join('；')
                      : (row.note || '—')),
                    h('td', { className: 'lbt-muted' }, row.by || '—'))),
              }))
          : null,

        error ? h('p', { className: 'lbt-error', role: 'alert' }, error) : null)
  }

  // ---- management views -------------------------------------------------


  return { PipelineDetailModal }
})
