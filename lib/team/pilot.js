// Limited local paper pilot. Crew credential is NOT a trusted DSH role identity.
// No live, broker-paper, automatic scheduling, standing limit orders or shorts.
import { existsSync } from 'node:fs'
import { normalizeTeamSpec, validateExistingPipeline } from './spec.js'
import { openTeamStore } from './store.js'
import { sessionState, roundToTick } from '../market.js'
import { applySlippage } from '../costs.js'
import { quoteAgeMs } from '../feed.js'
import { logicalSlot } from './cycles.js'
import { inspectDeployment, contextPack } from './deployment.js'
import { buildLearningReport } from './episodes.js'
import { normalizePortfolioPolicy,validatePortfolioSpecs } from './portfolio.js'
import { evaluateRegistered } from './experiments.js'
import { inspectTeamLedger } from './ledger-integrity.js'
const refusal = (code, message) => Object.assign(new Error(`[${code}] ${message}`), { code, definitive: true })
export function createTeamPilot({ rawSpecs = [], rawPortfolio = null, file, now = Date.now, holidays = {}, slippageBps = 5, paperLedger }) {
  if (!Array.isArray(rawSpecs)) throw refusal('TEAM_SPEC','teamPilotSpecs 必须为数组。')
  const specs = new Map()
  for (const raw of rawSpecs) { const spec = normalizeTeamSpec(raw); if (specs.has(spec.pipeline)) throw refusal('TEAM_SPEC','重复管线。'); specs.set(spec.pipeline,spec) }
  const workspaceIds = new Set()
  const portfolio = normalizePortfolioPolicy(rawPortfolio)
  let store = specs.size || portfolio || existsSync(file) ? openTeamStore(file) : null
  try {
    const configured = [...specs.values()]
    for (const row of store?.workspaceSpecs() || []) {
      const spec = normalizeTeamSpec(JSON.parse(row.raw))
      if (row.pipeline !== spec.pipeline || store.get(row.pipeline)?.digest !== spec.digest) throw refusal('TEAM_STORAGE','工作区试点配置与持久记录不一致。')
      if (specs.has(spec.pipeline)) throw refusal('TEAM_SPEC','不得同时在宿主配置和工作区配置同一条试点管线。')
      workspaceIds.add(spec.pipeline)
      specs.set(spec.pipeline, spec)
    }
    validatePortfolioSpecs(portfolio, specs.values())
    store?.portfolio.initialize(portfolio, now())
    for (const spec of configured) store.register(spec, now())
  } catch (error) {
    store?.close()
    throw error
  }
  // Never resume an in-flight cycle. Workspace pilots also need fresh browser
  // activation on boot, including when the Host drops its paperOnly policy.
  for (const row of store?.list() || []) {
    if (store.cycles.running(row.pipeline) || (workspaceIds.has(row.pipeline) && row.status === 'active')) {
      store.pause(row.pipeline, now(), 'plugin-restart')
    }
  }
  const has = pipeline => Boolean(pipeline && (specs.has(pipeline) || store?.get(pipeline)))
  const specFor = pipeline => { const spec = specs.get(pipeline); if (!spec) throw refusal('TEAM_PAUSED','原试点配置已移除，保持停火。'); return spec }
  function readIntegrity(pipeline, facts, durable = false) {
    const paper = paperLedger()
    const ledger = durable ? { orders: paper.persistedOrders() } : paper.state
    return inspectTeamLedger(pipeline, facts, ledger, paper.loadProblem)
  }
  function assertLedger(pipeline) {
    if (paperLedger && !readIntegrity(pipeline, store.executionFacts(pipeline)).ready) {
      throw refusal('TEAM_PAPER_INTEGRITY', '模拟账本与团队意图存在差异，请暂停并核对。')
    }
  }
  function assertEmptySlot(spec, slot) {
    const ledger = paperLedger?.()
    const durable = ledger?.persistedOrders()
    const current = ledger?.state?.orders
    const facts = store.executionFacts(spec.pipeline)
    if (ledger?.loadProblem ||
      !inspectTeamLedger(spec.pipeline, facts, { orders: durable }).ready ||
      !inspectTeamLedger(spec.pipeline, facts, { orders: current }).ready) {
      throw refusal('TEAM_PAPER_INTEGRITY', '无法确认当前及磁盘账本，请暂停并核对。')
    }
    const inSlot = time => time >= slot.startAt && time < slot.endAt
    const related = order => order.pipeline === spec.pipeline || spec.symbols.includes(order.symbol)
    const blocks = order => {
      if (!related(order)) return false
      if (['New','PartialFilled','PartiallyFilled'].includes(order.status)) return true
      const created = Date.parse(order.createdAt)
      const filled = Date.parse(order.filledAt)
      return !Number.isFinite(created) || inSlot(created) || inSlot(filled) ||
        (order.status === 'Filled' && !Number.isFinite(filled))
    }
    if (current.some(blocks) || durable.some(blocks)) {
      throw refusal('TEAM_CYCLE_NOT_EMPTY', '本时隙有相关订单、成交或未结委托，不能恢复。')
    }
  }
  return {
    has,
    get enabled() { return Boolean(store) },
    expectsPaper: () => store?.expectsPaper() ?? false,
    isWorkspaceSpec: pipeline => workspaceIds.has(pipeline),
    assertNewWorkspaceSpec(spec) {
      if (has(spec.pipeline)) throw refusal('TEAM_ALREADY_CONFIGURED','管线已有试点，不能用草稿覆盖。')
      validatePortfolioSpecs(portfolio, [...specs.values(), spec])
    },
    saveWorkspaceSpec(raw, digest) {
      const spec = normalizeTeamSpec(raw)
      this.assertNewWorkspaceSpec(spec)
      if (spec.digest !== digest) throw refusal('TEAM_DRAFT_CHANGED','草稿已变化，请重新预览。')
      if (!store) store = openTeamStore(file)
      const row = store.registerWorkspace(spec, raw, now())
      specs.set(spec.pipeline, spec)
      workspaceIds.add(spec.pipeline)
      return row
    },
    recoveryPlan(pipeline) {
      if (!has(pipeline)) throw refusal('TEAM_UNKNOWN', '未登记试点。')
      return readIntegrity(pipeline, store.executionFacts(pipeline), true)
    },
    recover(pipeline, digest) {
      if (!has(pipeline)) throw refusal('TEAM_UNKNOWN', '未登记试点。')
      return store.recoverIntents(pipeline, digest, facts => {
        const disk = readIntegrity(pipeline, facts, true)
        const current = readIntegrity(pipeline, facts)
        if (disk.digest !== current.digest) {
          throw refusal('TEAM_RECOVERY_CHANGED', '当前进程与磁盘账本不一致，请恢复一致性后重新核对。')
        }
        return disk
      }, now())
    },
    portfolioStatus:()=>store?.portfolio.status()??null,
    approvePortfolio:digest=>{if(!store)throw refusal('TEAM_PORTFOLIO','No portfolio configured');return store.portfolio.approve(portfolio,digest,now())},
    list: () => (store?.list() || []).map(row => ({ ...row, spec: specs.get(row.pipeline) || null, unresolved: store.unresolved(row.pipeline), cycle:store.cycles.latest(row.pipeline) })),
    registerExperiment(pipeline,input) {return store.experiments.register(pipeline,input,now(),specFor(pipeline).strategy)},
    listExperiments(pipeline) {if(!has(pipeline))throw refusal('TEAM_UNKNOWN','Unknown team');return store.experiments.list(pipeline)},
    evaluateExperiment(pipeline, id, paperState, { freezeDigest } = {}) {
      if (!has(pipeline)) throw refusal('TEAM_UNKNOWN', 'Unknown team')
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw refusal('TEAM_EXPERIMENT', '请输入有效的实验 ID。')
      const evaluate = experiment => evaluateRegistered(this.learnReport(pipeline, paperState), experiment, now())
      if (freezeDigest !== undefined) return store.experiments.freeze(pipeline, id, freezeDigest, now(), evaluate)
      return store.experiments.result(pipeline, id) ?? evaluate(store.experiments.find(pipeline, id))
    },
    runLearning(paperState) {
      const time = now()
      return store?.experiments.runDue(time, experiment =>
        evaluateRegistered(this.learnReport(experiment.pipeline, paperState), experiment, time)) ?? []
    },
    learnReport(pipeline,paperState) {
      if (!has(pipeline)) throw refusal('TEAM_UNKNOWN','未登记试点。')
      return buildLearningReport(store.learningFacts(), paperState, pipeline, paperLedger?.().loadProblem)
    },
    inspect(pipeline,actual) {
      const row=this.list().find(r=>r.pipeline===pipeline)
      if(!row) throw refusal('TEAM_UNKNOWN','未登记试点。')
      const result=inspectDeployment(row,{...actual,now:now()})
      try{store.portfolio.assertReady()}catch(error){result.blockers.push(error.code||'TEAM_PORTFOLIO');result.state='blocked';result.nextAction='resolve-blockers'}
      if (paperLedger) {
        const ledger = readIntegrity(pipeline, store.executionFacts(pipeline))
        result.ledger = { issueCount: ledger.issues.length, recoverable: ledger.candidates.length }
        if (!ledger.ready) {
          result.blockers.push('TEAM_PAPER_INTEGRITY')
          result.state = 'blocked'
          result.nextAction = 'reconcile-paper-ledger'
        }
      }
      return result
    },
    supervise(actualFor) {
      const alerts=[]
      for(const row of this.list()) {
        if(row.status!=='active') continue
        const diagnosis=this.inspect(row.pipeline,actualFor(row.pipeline))
        const cycle=row.cycle, time=now()
        const reasons=[...diagnosis.blockers]
        if(cycle?.state==='running' && (cycle.leaseUntil<=time || cycle.endAt<=time)) reasons.push('CYCLE_EXPIRED')
        if(reasons.length){store.pause(row.pipeline,time,reasons.join(','));alerts.push({pipeline:row.pipeline,reasons})}
      }
      return alerts
    },
    cycleWindow(row, diagnosis, allowResume = false) {
      const spec=row.spec, time=now()
      if(!spec?.runtime?.requireCycle) return null
      let slot
      try { slot=logicalSlot(spec,time,holidays) } catch(error) {
        if(error.code!=='TEAM_SESSION') throw error
        return {state:'closed'}
      }
      const endsAt=Math.min(slot.endAt,Date.parse(spec.pilotUntil))
      if(endsAt<=time||diagnosis.blockers.length) return {state:'closed',endsAt}
      const previous=store.cycles.lastInSlot(spec.pipeline,slot.id)
      if(!previous) return {state:'open',endsAt}
      if(row.status==='active'&&previous.state==='running'&&previous.leaseUntil>time&&previous.endAt>time) return {state:'running',endsAt}
      if(allowResume) {
        try {
          store.cycles.checkResume(spec,slot,previous.fence,time,()=>assertEmptySlot(spec,slot))
          return {state:'resumable',endsAt}
        } catch (error) { if(!error.definitive) throw error }
      }
      return {state:'consumed',endsAt}
    },
    cycleAction(action,pipeline,{fence,actual,paperState}={}) {
      const spec=specFor(pipeline)
      if(!spec.runtime?.requireCycle) throw refusal('TEAM_CYCLE_DISABLED','该试点尚未启用轮次协议。')
      const diagnosis=this.inspect(pipeline,actual)
      if(action==='resume' ? diagnosis.blockers.length : diagnosis.state!=='active') throw refusal('TEAM_NOT_READY','团队部署未就绪。')
      const time=now(),slot=logicalSlot(spec,time,holidays)
      if(action!=='start' && (!Number.isSafeInteger(fence)||fence<=0)) throw refusal('TEAM_CYCLE','需要有效 fence。')
      const cycle=action==='start'?store.cycles.start(spec,slot,time):action==='heartbeat'?store.cycles.heartbeat(spec,slot,fence,time):action==='finish'?store.cycles.finish(spec,slot,fence,time):
        action==='resume'?store.cycles.resume(spec,slot,fence,time,()=>assertEmptySlot(spec,slot)):null
      if(!cycle) throw refusal('TEAM_CYCLE','未知操作。')
      return {cycle,context:contextPack(spec,cycle,paperState,store.usage(pipeline,slot.day,slot.id))}
    },
    proposalCycle(pipeline) {
      if(!has(pipeline)) return null
      const spec=specFor(pipeline)
      if(!spec.runtime?.requireCycle) return null
      const time=now(),slot=logicalSlot(spec,time,holidays)
      return store.cycles.requireCycle(spec,slot.id,time).fence
    },
    bindTicket(pipeline,fence,ticket) {
      if(fence===null) return
      const spec=specFor(pipeline),time=now(),slot=logicalSlot(spec,time,holidays)
      store.cycles.bind(spec,slot,fence,`${pipeline}:${ticket.id}:${ticket.createdAt}`,time)
    },
    assertTicket(pipeline,ticket) {
      if(!has(pipeline)) return
      const spec=specFor(pipeline)
      if(!spec.runtime?.requireCycle) return
      const time=now(),slot=logicalSlot(spec,time,holidays)
      store.cycles.assertTicket(spec,slot.id,time,`${pipeline}:${ticket.id}:${ticket.createdAt}`)
    },
    pause(pipeline) { if (has(pipeline)) return store.pause(pipeline,now()); return null },
    pauseAll() { for (const row of store?.list() || []) if (row.status === 'active') store.pause(row.pipeline,now()) },
    activate(pipeline, digest, { current, others, crew, mode, pendingOrders }) {
      const spec = specFor(pipeline)
      validateExistingPipeline(spec,current,others)
      if (mode !== 'paper' || !crew?.enabled || !current.crewRequired || pendingOrders) throw refusal('TEAM_NOT_READY','仅本地模拟盘、启用 crew 且无存量挂单可激活。')
      assertLedger(pipeline)
      return store.activate(spec,digest,now())
    },
    assertProposal(pipeline, mode, crew) {
      if (!has(pipeline)) return
      const spec = specFor(pipeline), row = store.get(pipeline)
      if (mode !== 'paper' || !crew?.enabled || row.status !== 'active' || row.digest !== spec.digest || now() >= Date.parse(spec.pilotUntil) || store.unresolved(pipeline)) throw refusal('TEAM_PAUSED','试点未就绪或非本地模拟盘。')
      store.portfolio.assertReady()
      assertLedger(pipeline)
      return spec
    },
    reserve({ pipeline, current, others, order, quote, ticket, crew, mode, paperState }) {
      if (!has(pipeline)) return null
      this.assertProposal(pipeline,mode,crew)
      const spec = specFor(pipeline); validateExistingPipeline(spec,current,others)
      if (!ticket || !spec.symbols.includes(order.symbol) || order.orderType !== 'MO' || !Number.isSafeInteger(order.quantity) || order.quantity <= 0) throw refusal('TEAM_ORDER','只允许已审核票据、白名单和整股市价单（本地撮合）。')
      if (String(ticket.thesis || '').trim().length < spec.minThesisChars || (ticket.evidence?.evidenceIds || []).length < spec.minEvidence) throw refusal('TEAM_EVIDENCE','理由或证据不足。')
      const time = now(), session = sessionState(spec.market,time,{ holidays }), age = quoteAgeMs(quote,time,{market:spec.market})
      if (!session.open || quote?.quotedAtSource === 'fetch' || age === null || !Number.isFinite(age) || age > spec.maxMarketDataAgeMs || !(Number(quote?.lastDone)>0)) throw refusal('TEAM_QUOTE','不在交易时段或行情不可用/过期。')
      const owned = paperState.positions?.[order.symbol]
      if (paperState.shorts?.[order.symbol] || (owned && owned.pipeline !== pipeline)) throw refusal('TEAM_POSITION','不允许空头或跨管线持仓。')
      if (order.side === 'Sell' && (!owned || order.quantity > Number(owned.quantity))) throw refusal('TEAM_POSITION','卖出只能减少本管线持仓。')
      if (!['Buy','Sell'].includes(order.side)) throw refusal('TEAM_ORDER','方向不合法。')
      const price = roundToTick(spec.market,applySlippage(Number(quote.lastDone),{ side:order.side,bps:slippageBps }))
      const cents = Math.ceil(price*order.quantity*100)
      if (order.side === 'Buy') {
        let cost = 0
        for (const pos of Object.values(paperState.positions || {})) {
          if (pos.pipeline !== pipeline || !(Number(pos.quantity) > 0)) continue
          const avg = Number(pos.avgCost)
          if (!Number.isFinite(avg) || avg <= 0) throw refusal('TEAM_POSITION','无法核实持仓成本。')
          cost += Number(pos.quantity) * avg
        }
        if (cost + cents / 100 > spec.capital) throw refusal('TEAM_CAPITAL','买入后持仓成本超过试点资本。')
      }
      // Exchange-local logical slot anchored to that session's opening minute.
      const slot = logicalSlot(spec,time,holidays).id
      const key = store.reserve(spec, { ticketKey: `${pipeline}:${ticket.id}:${ticket.createdAt}`, day: session.date, slot, cents, order, now: time })
      return { key, at: time }
    },
    finish(reservation, state, orderId) {
      if (reservation) store.finish(reservation.key, state, orderId ? String(orderId) : null, now())
    },
    close() { store?.close() },
  }
}
