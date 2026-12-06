import { normalizeTeamSpec, validateExistingPipeline } from './spec.js'
import { normalizePortfolioPolicy,validatePortfolioSpecs } from './portfolio.js'
// Read-only plan for existing pipelines. Never provisions or claims account risk capacity.
export function batchPlan(rawSpecs,pipelines,now=Date.now(),rawPolicy=null){
  if(!Array.isArray(rawSpecs)||!rawSpecs.length||rawSpecs.length>10||!Array.isArray(pipelines))throw new Error('Expected 1..10 specs and pipeline items')
  const specs=rawSpecs.map(normalizeTeamSpec),seen=new Set(),symbols=new Set(),totals=new Map()
  for(const spec of specs){
    if(seen.has(spec.pipeline))throw new Error('Duplicate pipeline in batch');seen.add(spec.pipeline)
    if(!spec.runtime?.requireCycle)throw new Error('Batch requires explicit cycle protocol')
    if(now>=Date.parse(spec.pilotUntil))throw new Error('Pilot expired')
    const matches=pipelines.filter(p=>p.id===spec.pipeline);if(matches.length!==1)throw new Error('Missing or ambiguous pipeline')
    validateExistingPipeline(spec,matches[0],pipelines)
    for(const symbol of spec.symbols){if(symbols.has(symbol))throw new Error('Overlapping symbols');symbols.add(symbol)}
    const k=`${spec.pool}:${spec.currency}`;const r=totals.get(k)||{pool:spec.pool,currency:spec.currency,capital:0,maxDailyNotional:0,maxOrdersPerDay:0};r.capital+=spec.capital;r.maxDailyNotional+=spec.maxDailyNotional;r.maxOrdersPerDay+=spec.maxOrdersPerDay;totals.set(k,r)
  }
  const policy=normalizePortfolioPolicy(rawPolicy);validatePortfolioSpecs(policy,specs)
  return {policy,policyState:policy?'requires-panel-approval':'single-active-team-default',schema:'team-batch-plan/v1',writes:false,automatic:false,state:'blocked',teams:specs.map(s=>({pipeline:s.pipeline,generation:s.generation,digest:s.digest,requestKey:`team:${s.pipeline}:${s.digest}`,intent:{timezone:s.timezone,everyMinutes:s.everyMinutes,pilotUntil:s.pilotUntil},state:'unverified'})),nominalTotals:[...totals.values()],requires:['human-approval','account-and-pool-capacity-verification','host-schedule-discovery','trusted-role-identity','runtime-isolation-test'],note:'仅核对配置和现有管线；不同币种不合计，不代表账户风控已通过或调度已创建。'}
}
