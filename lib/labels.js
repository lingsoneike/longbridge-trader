// Small naming helpers shared by tools and panel rows.
//
// `POOL_LABEL` stays in lib/pools.js (it is pool data); these two functions
// only choose how to present it, and have no store or broker dependencies.
import { POOL_LABEL } from './pools.js'

export function poolLabelFor(poolId, currency) {
  return `${POOL_LABEL[poolId] || '资金池'}（${currency}）`
}

export function pipelineLabel(pipeline) {
  return `${pipeline.id} ${pipeline.name}（${POOL_LABEL[pipeline.pool] || pipeline.pool}）`
}
