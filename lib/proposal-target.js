/**
 * Which pipeline (and team) a proposal belongs to.
 *
 * The pipeline is the object every later cap is measured against, so it is
 * resolved first: a crew token can pick it, but the `pipeline` argument can
 * never override a token. A team-scoped pipeline can only be traded by that
 * team — the token is the authorisation, not a label.
 */

export function resolveProposalTarget(deps = {}) {
  const required = ['role', 'pipelines', 'crews', 'crewScope', 'pipelineById', 'pipelineLabel', 'POOL_LABEL']
  for (const name of required) {
    if (deps[name] === undefined) throw new TypeError(`resolveProposalTarget 需要 ${name}。`)
  }
  const { role, pipelines, crews, crewScope, pipelineById, pipelineLabel, POOL_LABEL } = deps
  const crewToken = String(deps.crewToken || '').trim()
  let pipelineId = String(deps.pipelineId || '').trim().toUpperCase()

  if (!pipelineId && crewToken) {
    const scoped = crewScope(crews, { token: crewToken })
    if (!scoped.ok) throw new Error(`[${scoped.code}] ${scoped.message}`)
    pipelineId = scoped.pipeline
  }
  if (!pipelineId) throw new Error('[PIPELINE_REQUIRED] 必须指定管线：先用 lb_pipeline list 看有哪些管线（或带 crew 凭证）。')
  const pipeline = pipelineById(pipelines, pipelineId)
  if (!pipeline) throw new Error(`[PIPELINE_UNKNOWN] 没有管线 ${pipelineId}，用 lb_pipeline list 查看。`)
  if (pipeline.enabled === false) {
    throw new Error(`[PIPELINE_DISABLED] 管线 ${pipelineLabel(pipeline)} 已停用，不能下单。`)
  }
  if (pipeline.pool !== role) {
    throw new Error(
      `[PIPELINE_POOL_MISMATCH] 管线 ${pipelineLabel(pipeline)} 属于${POOL_LABEL[pipeline.pool] || pipeline.pool}，` +
        `而这个角色是${POOL_LABEL[role] || role}；短线和长线不能互相借管线额度。`,
    )
  }

  const crewCheck = crewScope(crews, {
    token: crewToken,
    pipeline: pipelineId,
    crewRequired: Boolean(pipeline.crewRequired),
  })
  if (!crewCheck.ok) throw new Error(`[${crewCheck.code}] ${crewCheck.message}`)

  return { pipelineId, pipeline, crewCheck }
}
