#!/usr/bin/env node
// Offline preflight and runtime inspection; no direct mutation of permissions.
import { readFileSync } from 'node:fs'
import { normalizeTeamSpec, validateExistingPipeline } from '../lib/team/spec.js'
import { openTeamStore } from '../lib/team/store.js'
import { buildLearningReport, evaluateCohort } from '../lib/team/episodes.js'
import { batchPlan } from '../lib/team/batch.js'
import { evaluateRegistered } from '../lib/team/experiments.js'
import { inspectTeamLedger } from '../lib/team/ledger-integrity.js'
import { managedPaperShape } from '../lib/paper.js'
const [command,...args] = process.argv.slice(2)
const opt = key => { const i=args.indexOf(`--${key}`); if(i<0 || !args[i+1]) throw new Error(`--${key} is required`); return args[i+1] }
const json = path => JSON.parse(readFileSync(path,'utf8'))
const specFromArgs=()=>normalizeTeamSpec(json(opt('spec')))
const emit=data=>console.log(JSON.stringify(data,null,2))
try {
  if(command==='portfolio-status'||command==='experiments') {
    const store=openTeamStore(opt('db'),{readOnly:true});try{emit(command==='portfolio-status'?store.portfolio?.status()??{status:'unmigrated'}:store.experiments?.list(opt('pipeline'))??[])}finally{store.close()}
  } else if(command==='batch-plan') {
    emit(batchPlan(json(opt('specs')),json(opt('pipelines')).items,Date.now(),args.includes('--portfolio')?json(opt('portfolio')):null))
  } else if (command === 'experiment-result') {
    const store = openTeamStore(opt('db'), { readOnly: true })
    try {
      const result = store.experiments?.result(opt('pipeline'), opt('id'))
      if (!result) throw new Error('No frozen result for this experiment')
      emit(result)
    } finally { store.close() }
  } else if (['learn-report', 'experiment-report', 'experiment-evaluate', 'paper-recovery-plan'].includes(command)) {
    // Cross-file consistency: take a backup with plugin stopped; not a live snapshot.
    if(!args.includes('--offline-backup'))throw new Error('Stop plugin, back up paper and SQLite together, then pass --offline-backup')
    const pipeline=opt('pipeline'),store=openTeamStore(opt('db'),{readOnly:true})
    try {
      if (!store.get(pipeline)) throw new Error('Unknown pipeline')
      if (command === 'paper-recovery-plan') {
        const paperPath = opt('paper')
        let paper
        let problem = null
        try {
          paper = json(paperPath)
          if (!managedPaperShape(paper)) problem = 'PAPER_LEDGER_INVALID'
        } catch (error) {
          problem = error.code === 'ENOENT' ? 'PAPER_LEDGER_MISSING' : 'PAPER_LEDGER_INVALID'
        }
        const plan = inspectTeamLedger(pipeline, store.executionFacts(pipeline), paper, problem)
        emit(plan)
        if (!plan.ready) process.exitCode = 2
      } else {
        const report = buildLearningReport(store.learningFacts(), json(opt('paper')), pipeline)
        emit(command === 'learn-report' ? report : command === 'experiment-report'
          ? evaluateCohort(report, { digest: opt('digest'), cutoff: opt('cutoff') })
          : store.experiments?.result(pipeline, opt('id')) ??
            evaluateRegistered(report, store.experiments?.find(pipeline, opt('id')), Date.now()))
      }
    } finally {store.close()}
  } else if (command==='plan' || command==='handoff') {
    const spec=specFromArgs(), pipelines=json(opt('pipelines')).items
    if (!Array.isArray(pipelines)) throw new Error('Invalid pipeline file')
    validateExistingPipeline(spec,pipelines.find(p=>p.id===spec.pipeline),pipelines)
    if (Date.now()>=Date.parse(spec.pilotUntil)) throw new Error('Pilot expired')
    if(command==='plan') emit({action:'review-in-panel',writes:false,mode:'paper',spec,provisioner:{status:'blocked',reason:'DSH schedule API and trusted identity not verified'},requires:['operator-config','plugin-restart','panel-activation']})
    else emit({schema:'team-handoff/v1',requestKey:`team:${spec.pipeline}:${spec.digest}`,pipeline:spec.pipeline,generation:spec.generation,digest:spec.digest,mode:'paper',intent:{timezone:spec.timezone,everyMinutes:spec.everyMinutes,pilotUntil:spec.pilotUntil},state:'blocked',executed:false,requires:['host-schedule-discovery','trusted-role-identity','human-approval'],note:'仅交接清单，不是 DSH 工具请求；不得据此声称 schedule 已创建。'})
  } else if (command==='status' || command==='doctor' || command==='reconcile' || command==='cycle-report') {
    const store=openTeamStore(opt('db'),{readOnly:true}); try {
      if(command==='cycle-report') {const pipeline=opt('pipeline');if(!store.get(pipeline))throw new Error('Unknown pipeline');emit({offline:true,pipeline,cycles:store.cycleReport(pipeline),note:'意图和票据关联事实，不代表结算收益或策略效果。'})}
      else if(command==='status') emit(store.list().map(row=>store.status(row.pipeline)))
      else if(command==='doctor') emit({offline:true,teams:store.list().map(row=>{const r=store.status(row.pipeline);return {pipeline:row.pipeline,unresolved:r.unresolved,cycle:r.cycle,blockers:[...(r.unresolved?['UNRESOLVED_INTENTS']:[]),...(r.cycle?.state==='running'&&r.cycle.leaseUntil<=Date.now()?['EXPIRED_LEASE']:[])]}}),schedule:'unverified'})
      else {const spec=specFromArgs(), row=store.get(spec.pipeline),status=row?store.status(spec.pipeline):null;const drift=!row?'MISSING':row.digest!==spec.digest?'DIGEST_MISMATCH':'MATCH';emit({offline:true,writes:false,pipeline:spec.pipeline,expectedDigest:spec.digest,actualDigest:row?.digest||null,drift,unresolved:status?.unresolved??null,cycle:status?.cycle??null,schedule:'unverified',next:drift==='MATCH'?'inspect-admitted-panel':'review-config-in-host'});if(drift!=='MATCH'||status?.unresolved) process.exitCode=2}
    } finally {store.close()}
  } else throw new Error('Usage: teamctl plan|handoff|status|doctor|reconcile|cycle-report|portfolio-status|experiments|batch-plan|learn-report|experiment-report|experiment-evaluate|experiment-result|paper-recovery-plan. See docs/team-v2-portfolio-learning.md for arguments.')
} catch (error) { console.error(error.message); process.exitCode=1 }
