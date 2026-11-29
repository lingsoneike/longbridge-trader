// CrewsManage — pages/CrewsManage
define('pages/CrewsManage', ['core/locale', 'core/format', 'core/constants', 'components/primitives', 'components/table'], (locale, format, constants, primitives, table) => {
const { t, EN_PANEL } = locale
const { money, num, percent, pct, parseSymbols, timeText, pnlTone } = format
const { POOL_LABEL, CAP_FIELDS, KIND_LABEL, RISK_LABEL, CURRENCIES, DEFAULT_CAPS, CREW_ROLE_LABEL } = constants
const { Card, Field, Badge, Empty, Stat, Meter } = primitives
const { Table } = table
  function CrewsManage({ data, busy, error, brief, onOpenTeam, onPrompt, onRotate, onClose, onRemove, onDetail }) {
    const crews = data.crews || []
    const pipelines = data.pipelines || []
    const covered = new Set(crews.map((crew) => crew.pipeline))
    const openable = pipelines.filter((pipeline) => !covered.has(pipeline.id))
    const [pick, setPick] = React.useState('')
    const target = pick || (openable[0] ? openable[0].id : '')
    return h('div', { className: 'lbt-manage', role: 'tabpanel', id: 'lbt-panel-crews', 'aria-labelledby': 'lbt-tab-crews' },
      h(Card, {
        title: '团队管理',
        hint: `${crews.length} 个团队 · 一条管线一个团队 · 上限 12（已关闭的也占位）`,
      },
        h('div', { className: 'lbt-inline-form' },
          h('span', { className: 'lbt-field-label' }, '给管线开团队：'),
          h('select', {
            className: 'lbt-sel',
            value: target,
            'aria-label': '给哪条管线开团队',
            disabled: busy || !openable.length,
            onChange: (event) => setPick(event.target.value),
          }, openable.length
            ? openable.map((pipeline) => h('option', { key: pipeline.id, value: pipeline.id }, `${pipeline.id} ${pipeline.name}`))
            : h('option', { value: '' }, '每条管线都有团队了')),
          h('button', {
            type: 'button',
            className: 'lbt-btn lbt-btn-primary lbt-btn-sm',
            disabled: busy || !target,
            onClick: () => onOpenTeam(target),
          }, busy ? t('panel.action.creating', '开通中…') : t('panel.crew.open', '开团队'))),
        h('p', { className: 'lbt-muted' },
          '凭证只出现在提示词里（12 位）：交给一个 subagent，它就只能动这一条管线。团队开着时这条线下单必须带 crew 凭证；轮换让旧凭证立刻失效；关闭恢复人工操作；删除才释放名额。'),
        h(Table, {
          head: [
            { label: '团队' }, { label: '名称' }, { label: '管线' }, { label: '角色' },
            { label: '战绩', num: true }, { label: '状态' }, { label: '更新' }, { label: '操作' },
          ],
          rows: crews.map((crew) =>
            h('tr', { key: crew.id, className: crew.enabled ? undefined : 'lbt-muted' },
              h('td', { className: 'lbt-mono' }, crew.id),
              h('td', null, crew.name),
              h('td', null, crew.pipelineMissing
                ? `${crew.pipeline}（管线已删除）`
                : `${crew.pipeline} ${crew.pipelineName || ''}`.trim()),
              h('td', null, (crew.roles || []).map((id) => CREW_ROLE_LABEL[id] || id).join(' / ') || '—'),
              h('td', { className: `lbt-num ${pnlTone(crew.stats?.realized)}` },
                crew.stats && crew.stats.fills
                  ? `${crew.stats.closes} 平 · ${num(crew.stats.realized, 0)}`
                  : h('span', { className: 'lbt-muted' }, '—')),
              h('td', null, h(Badge, { tone: crew.enabled ? 'ok' : 'neutral' }, crew.enabled ? '启用' : '已关闭')),
              h('td', null, timeText(crew.updatedAt)),
              h('td', null,
                h('div', { className: 'lbt-row-actions' },
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy, onClick: () => onDetail(crew.id) }, '详情'),
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy, onClick: () => onPrompt(crew.id) }, t('panel.crew.prompt', '看提示词')),
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy || crew.pipelineMissing, onClick: () => onRotate(crew.id) }, t('panel.crew.rotate', '轮换凭证')),
                  crew.enabled
                    ? h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy, onClick: () => onClose(crew.id) }, t('panel.crew.close', '关闭'))
                    : h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm', disabled: busy || crew.pipelineMissing, onClick: () => onOpenTeam(crew.pipeline) }, t('panel.crew.reopen', '重新打开')),
                  h('button', { type: 'button', className: 'lbt-btn lbt-btn-sm lbt-btn-danger', disabled: busy, onClick: () => onRemove(crew) }, t('panel.crew.delete', '删除')))))),
          empty: '还没有团队：选一条管线开一个。',
        }),
        brief
          ? h('div', null,
              h('p', { className: 'lbt-muted' }, '把下面这段原样交给一个 subagent（它只拿到这条线的范围）：'),
              h('textarea', {
                className: 'lbt-textarea lbt-brief',
                readOnly: true,
                rows: 12,
                value: brief,
                'aria-label': '团队提示词',
              }))
          : null,
        error ? h('p', { className: 'lbt-error', role: 'alert' }, error) : null))
  }

  // One team's history: what it changed (strategy iteration), and what it is good at.

  return { CrewsManage }
})
