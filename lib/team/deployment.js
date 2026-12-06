import { validateExistingPipeline } from './spec.js'
// Evidence-based reconciliation. Does not mutate DSH or infer schedule existence.
export function inspectDeployment(row,{current,others=[],crew,mode,pendingOrders=false,now=Date.now()}) {
  const spec=row.spec, blockers=[]
  if(!spec) blockers.push('SPEC_REMOVED')
  else {
    if(row.digest!==spec.digest) blockers.push('CONFIG_DRIFT')
    if(now>=Date.parse(spec.pilotUntil)) blockers.push('PILOT_EXPIRED')
    try {validateExistingPipeline(spec,current,others)} catch {blockers.push('PIPELINE_DRIFT')}
  }
  if(mode!=='paper') blockers.push('MODE_NOT_LOCAL_PAPER')
  if(!crew?.enabled || !current?.crewRequired) blockers.push('CREW_NOT_READY')
  if(pendingOrders) blockers.push('PENDING_ORDERS')
  if(row.unresolved) blockers.push('UNRESOLVED_INTENTS')
  return {pipeline:row.pipeline,digest:row.digest,generation:row.generation,state:blockers.length?'blocked':row.status==='active'?'active':'ready-for-human-activation',blockers,
    schedule:{state:'unverified',automatic:false},nextAction:blockers.length?'resolve-blockers':row.status==='active'?'operator-cycle-or-legacy':'human-activation'}
}
export function contextPack(spec,cycle,paperState={},usage={dailyOrders:0,dailyNotional:0,cycleOrders:0}) {
  const positions=Object.entries(paperState.positions||{}).filter(([symbol,p])=>spec.symbols.includes(symbol)&&p.pipeline===spec.pipeline).map(([symbol,p])=>({symbol,quantity:Number(p.quantity),avgCost:Number(p.avgCost)}))
  return {pipeline:spec.pipeline,mode:'paper',cycleId:cycle.slot,fence:cycle.fence,leaseUntil:cycle.leaseUntil,generation:spec.generation,specDigest:spec.digest,
    symbols:spec.symbols,currency:spec.currency,positions,risk:{maxOrderNotional:spec.maxOrderNotional,maxDailyNotional:spec.maxDailyNotional,maxOrdersPerDay:spec.maxOrdersPerDay,maxOrdersPerCycle:spec.maxOrdersPerCycle},
    usage,remaining:{dailyOrders:Math.max(0,spec.maxOrdersPerDay-usage.dailyOrders),dailyNotional:Math.max(0,spec.maxDailyNotional-usage.dailyNotional),cycleOrders:Math.max(0,spec.maxOrdersPerCycle-usage.cycleOrders)},
    identity:'operator-started; crew is not role identity',marketSnapshot:null}
}
