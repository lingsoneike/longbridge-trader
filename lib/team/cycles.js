// Persistent, operator-started local-paper cycles. Not DSH identity or scheduling.
import { sessionState, SESSIONS } from '../market.js'
export const cycleError = (code,message) => Object.assign(new Error(`[${code}] ${message}`),{code,definitive:true})
export function logicalSlot(spec,now,holidays={}) {
  const s=sessionState(spec.market,now,{holidays})
  if (!s.open) throw cycleError('TEAM_SESSION','不在交易时段。')
  const w=SESSIONS[spec.market].find(([start,end])=>s.minutes>=start&&s.minutes<end)
  if (!w) throw cycleError('TEAM_SESSION','没有有效时隙。')
  const start=w[0]+Math.floor((s.minutes-w[0])/spec.everyMinutes)*spec.everyMinutes
  const early=s.earlyCloseAt ? Number(s.earlyCloseAt.slice(0,2))*60+Number(s.earlyCloseAt.slice(3,5)) : w[1]
  const end=Math.min(w[1],start+spec.everyMinutes,Number.isFinite(early)?early:w[1])
  const minute = Math.floor(now/60000)*60000
  return {id:`${spec.pipeline}:${s.date}:${start}`,day:s.date,startAt:minute+(start-s.minutes)*60000,endAt:minute+(end-s.minutes)*60000}
}
export function installCycles(db,{tx,get,unresolved,event,assertStart=()=>{},assertActivate=()=>{}}) {
  const running=p=>db.prepare("SELECT * FROM team_cycles WHERE pipeline=? AND state='running'").get(p)
  const latest=p=>db.prepare('SELECT * FROM team_cycles WHERE pipeline=? ORDER BY fence DESC LIMIT 1').get(p)||null
  const requireActive=(spec,now)=>{const r=get(spec.pipeline);if (!r||r.status!=='active'||r.digest!==spec.digest||now>=Date.parse(spec.pilotUntil)||unresolved(spec.pipeline)) throw cycleError('TEAM_NOT_READY','团队未就绪。')}
  const requireCycle=(spec,slot,now,fence)=>{requireActive(spec,now);const r=running(spec.pipeline);if(!r||r.digest!==spec.digest||r.slot!==slot||r.leaseUntil<=now||r.endAt<=now||(fence!==undefined&&r.fence!==fence)) throw cycleError('TEAM_CYCLE','轮次不存在、过期或已被替换。');return r}
  const invalidate=(p,now,reason)=>{const r=running(p);if(r){db.prepare("UPDATE team_cycles SET state='failed',finishedAt=?,reason=? WHERE fence=?").run(now,reason,r.fence);event(p,'cycle.failed',now,{fence:r.fence,reason})}}
  const lastInSlot = (p,slot) => db.prepare('SELECT * FROM team_cycles WHERE pipeline=? AND slot=? ORDER BY fence DESC LIMIT 1').get(p,slot)
  const intentCount = (p,slot) => db.prepare('SELECT COUNT(*) n FROM execution_intents WHERE pipeline=? AND slot=?').get(p,slot).n
  function insert(spec,slot,now,{previousFence,endAt:previousEnd}={}) {
    const endAt = Math.min(slot.endAt,Date.parse(spec.pilotUntil),previousEnd??Infinity)
    const leaseUntil = Math.min(endAt,now+spec.runtime.leaseSeconds*1000)
    if (leaseUntil<=now) throw cycleError('TEAM_CYCLE','无有效租约。')
    const result = db.prepare("INSERT INTO team_cycles(pipeline,slot,digest,state,startedAt,leaseUntil,endAt) VALUES(?,?,?,'running',?,?,?)")
      .run(spec.pipeline,slot.id,spec.digest,now,leaseUntil,endAt)
    event(spec.pipeline,previousFence?'cycle.resumed':'cycle.started',now,{fence:Number(result.lastInsertRowid),slot:slot.id,...(previousFence?{previousFence}:{})})
    return latest(spec.pipeline)
  }
  function checkResume(spec,slot,fence,now,checkLedger) {
    const p=spec.pipeline, previous=lastInSlot(p,slot.id), config=get(p)
    if(!previous||previous.fence!==fence||latest(p)?.fence!==fence||previous.digest!==spec.digest||config?.digest!==spec.digest||
      previous.leaseUntil>now||previous.endAt<=now||slot.endAt<=now||now>=Date.parse(spec.pilotUntil)) {
      throw cycleError('TEAM_CYCLE_RESUME','只能恢复当前时隙刚超时的轮次，请刷新后重试。')
    }
    if(previous.state==='failed'&&previous.reason==='CYCLE_EXPIRED') {
      const pause=db.prepare("SELECT detail FROM team_events WHERE pipeline=? AND type='team.paused' ORDER BY id DESC LIMIT 1").get(p)
      if(!pause||JSON.parse(pause.detail).reason!=='CYCLE_EXPIRED') throw cycleError('TEAM_CYCLE_RESUME','试点不是因轮次超时而暂停。')
    } else if(previous.state!=='running'||config.status!=='active') {
      throw cycleError('TEAM_CYCLE_RESUME','已结束或手动暂停的轮次不能恢复。')
    }
    if(intentCount(p,slot.id)||unresolved(p)) throw cycleError('TEAM_CYCLE_NOT_EMPTY','本时隙已有执行意图或存在未决意图，不能恢复。')
    checkLedger()
    assertActivate(spec)
    return previous
  }
  return {
    latest,running,requireCycle,invalidate,lastInSlot,checkResume,
    start(spec,slot,now){return tx(()=>{
      requireActive(spec,now)
      if(running(spec.pipeline)) throw cycleError('TEAM_CYCLE_BUSY','已有运行轮次。')
      assertStart()
      if(lastInSlot(spec.pipeline,slot.id)) throw cycleError('TEAM_CYCLE_DUPLICATE','本时隙已登记，不重复开启。')
      return insert(spec,slot,now)
    })},
    resume(spec,slot,fence,now,checkLedger){return tx(()=>{
      const previous=checkResume(spec,slot,fence,now,checkLedger)
      if(previous.state==='running') invalidate(spec.pipeline,now,'CYCLE_EXPIRED')
      assertStart()
      const cycle=insert(spec,slot,now,{previousFence:fence,endAt:previous.endAt})
      db.prepare("UPDATE team_config SET status='active',updatedAt=? WHERE pipeline=?").run(now,spec.pipeline)
      return cycle
    })},
    heartbeat(spec,slot,fence,now){return tx(()=>{const r=requireCycle(spec,slot.id,now,fence);db.prepare('UPDATE team_cycles SET leaseUntil=? WHERE fence=?').run(Math.min(r.endAt,now+spec.runtime.leaseSeconds*1000),fence);return latest(spec.pipeline)})},
    finish(spec,slot,fence,now){return tx(()=>{const r=requireCycle(spec,slot.id,now,fence);const count=db.prepare('SELECT COUNT(*) n FROM execution_intents WHERE pipeline=? AND slot=?').get(spec.pipeline,r.slot).n;db.prepare("UPDATE team_cycles SET state='done',finishedAt=?,reason=? WHERE fence=?").run(now,count?'intents-recorded':'no-intent',fence);event(spec.pipeline,'cycle.done',now,{fence,intents:count});return latest(spec.pipeline)})},
    bind(spec,slot,fence,ticketKey,now){return tx(()=>{requireCycle(spec,slot.id,now,fence);db.prepare('INSERT INTO cycle_tickets(ticketKey,fence) VALUES(?,?)').run(ticketKey,fence);event(spec.pipeline,'cycle.ticket',now,{fence,ticketKey})})},
    assertTicket(spec,slot,now,ticketKey){const r=requireCycle(spec,slot,now);const b=db.prepare('SELECT fence FROM cycle_tickets WHERE ticketKey=?').get(ticketKey);if(!b||b.fence!==r.fence)throw cycleError('TEAM_STALE_TICKET','票据不属于当前轮次。');return r},
  }
}
