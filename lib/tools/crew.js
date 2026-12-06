// lb_crew: list/open/prompt are tool-side; rotate/close/remove are human
// switches. The team token is the only authorisation — the team id printed by
// list is not a secret and never authorises anything.

export const CREW_DESCRIPTION =
  '管线团队：一条管线配一个 agent 团队（方向研究员 / 交易员 / 风控审核 / 执行巡检四顶帽子）。' +
  'open 会建团队并返回一段可直接粘贴的提示词（含 crew 凭证）：把这段提示词交给一个 subagent，' +
  '它就只能动这一条管线——管线由凭证反解，给别的管线会被 CREW_SCOPE 拒绝。' +
  '团队开着的时候，这条管线的下单必须带 crew 凭证（CREW_REQUIRED）；轮换后旧凭证立刻失效。' +
  '凭证只能交易：白名单/上限/方向/资金都归人，带凭证去改会被拒。' +
  '工具侧只能 open/list/prompt；rotate/close/remove 是人的终止开关，调用会返回 HUMAN_ONLY，请人在面板里操作。' +
  'open/prompt 要出示凭证（团队编号不算）；close/remove 不会把管线交回给人——那一步只在人自己的面板里。' +
  'list 只读；其余会写团队文件与审计；remove 还要 confirm="DELETE"。'

export const CREW_PARAMETERS = {
  action: { type: 'string', required: true, description: 'open / list / rotate / close / prompt / remove。' },
  pipeline: { type: 'string', description: 'open：管线编号，例如 PL000001。' },
  crew: {
    type: 'string',
    description: '团队凭证 token（不是团队编号）。open 已有团队时也需要；rotate / close / prompt / remove 必填。',
  },
  name: { type: 'string', description: 'open：团队名字（可不填，默认用管线编号）。' },
  confirm: { type: 'string', description: 'remove：必须写 DELETE。' },
}

export function createCrewTool({
  isManaged = () => false,
  pipelines,
  crews,
  humanOnly,
  crewByExactToken,
  pipelineById,
  pipelineCrew,
  openCrew,
  setCrewRequired,
  saveOrThrow,
  persistCrews,
  crewBrief,
  poolLabel,
  audit,
  auditFile,
  ts,
  table,
  NL,
}) {
  return async function crew(args) {
    const action = String(args.action || '').trim().toLowerCase()
    const pipelineId = String(args.pipeline || '').trim().toUpperCase()
    const crewToken = String(args.crew || '').trim()
    if (['rotate', 'close', 'remove'].includes(action)) humanOnly()

    // The team id is printed by lb_crew list and shown in the panel, so it is
    // not a secret and must never authorise anything. Only the token does.
    const requireToken = (label) => {
      const item = crewByExactToken(crewToken)
      if (item && item.enabled === false) {
        throw new Error('[CREW_CLOSED] 这个团队已经关闭；关闭是终止开关，旧凭证不能复活它，请人在面板里重新开团队。')
      }
      if (!item) {
        throw new Error(
          `[CREW_REQUIRED] ${label}要出示团队凭证 crew=<TOKEN>。团队编号（CR000001）不是凭证——它在 list 里就能看到。` +
            '凭证只在 open / rotate / prompt 的输出里给出；找不到就让人在自己的面板里操作。',
        )
      }
      return item
    }

    if (action === 'list' || action === 'status') {
      const items = Array.isArray(crews.items) ? crews.items : []
      if (!items.length) {
        return [
          '还没有团队。',
          '给一条管线开一个：lb_crew action=open pipeline=PL000001 → 会返回可直接粘贴的团队提示词。',
        ].join(NL)
      }
      const rows = [['团队', '管线', '角色', '状态', '更新']]
      for (const item of items) {
        const pipeline = pipelineById(pipelines, item.pipeline)
        rows.push([
          item.id,
          `${item.pipeline}${pipeline ? ` ${pipeline.name}` : '（管线已删除）'}`,
          (item.roles || []).join('/'),
          item.enabled ? '启用' : '已关闭',
          ts(item.updatedAt),
        ])
      }
      return [
        table(rows),
        '',
        '团队开着的管线：下单必须带 crew 凭证；要人工直接操作，请在人自己的面板里关闭团队。',
        '凭证只在 open / rotate / prompt 的输出里给出——而且这三件事本身都要先出示凭证。',
      ].join(NL)
    }

    if (action === 'open') {
      const pipeline = pipelineById(pipelines, pipelineId)
      if (!pipeline) throw new Error(`[PIPELINE_UNKNOWN] 没有管线 ${pipelineId || '（未指定）'}，用 lb_pipeline list 看。`)
      const existing = pipelineCrew(pipeline.id)
      if (isManaged(pipeline.id) && !existing) humanOnly()
      const holdsToken = existing && String(existing.token || '').toUpperCase() === crewToken.toUpperCase()
      if (existing && !holdsToken) {
        throw new Error(
          `[CREW_EXISTS] 管线 ${pipeline.id} 已经有团队 ${existing.id}${existing.enabled ? '' : '（已关闭）'}。` +
            `要拿它的提示词请 lb_crew action=prompt crew=<凭证>；要换人接收请先 rotate。` +
            '团队一旦开出来，凭证只发给持凭证的人——重新 open 不能把凭证再发一遍。',
        )
      }
      const result = openCrew(crews, { pipeline: pipeline.id, name: args.name })
      if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
      if (!setCrewRequired(pipeline, true)) {
        throw new Error(
          `[PERSIST_FAILED] 管线 ${pipeline.id} 的“必须带凭证”标记没能写盘；团队已建好但不能投入使用，请检查磁盘后重开团队。`,
        )
      }
      saveOrThrow('团队', persistCrews())
      audit(auditFile, { event: 'crew.opened', crewId: result.crew.id, pipelineId: pipeline.id, reopened: result.reopened })
      const lines = [
        result.created
          ? `已给管线 ${pipeline.id}（${pipeline.name}）开了团队 ${result.crew.id}。`
          : result.reopened
            ? `团队 ${result.crew.id} 原来是关着的，已重新打开，并换了新凭证（旧凭证作废）。`
            : `管线 ${pipeline.id} 已经有团队 ${result.crew.id}，凭证未变。`,
        '把下面这段原样交给一个 subagent（或一个角色），它就只能操作这条管线：',
        '',
        crewBrief(result.crew, pipeline, { poolLabel: poolLabel[pipeline.pool] || pipeline.pool }),
        '',
        '团队开着时这条管线的下单必须带 crew 凭证；收工用 lb_crew action=close crew=<凭证>。',
      ]
      return lines.join(NL)
    }

    const item = requireToken('看提示词')

    if (action === 'prompt') {
      const pipeline = pipelineById(pipelines, item.pipeline)
      if (!pipeline) throw new Error(`[PIPELINE_UNKNOWN] 团队 ${item.id} 指向的管线不在了。`)
      return [
        `团队 ${item.id}（${item.enabled ? '启用' : '已关闭'}）的提示词：`,
        '',
        crewBrief(item, pipeline, { poolLabel: poolLabel[pipeline.pool] || pipeline.pool }),
      ].join(NL)
    }

    throw new Error('[BAD_ACTION] action 只能是 open / list / rotate / close / prompt / remove。')
  }
}
