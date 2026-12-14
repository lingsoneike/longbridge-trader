// A03/B03: independent plugin instances with distinct HTTP surfaces and one temporary claim store.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { boot, cleanup, home } from '../longbridge-trader/test/blackbox/_env.mjs'
import { prefix, key, fake, dto, action, ok, dispose, seed, plan, draftList, activity, waitFor } from '../longbridge-trader/test/blackbox/_timed-research.mjs'

function records(path, slot, veto) {
  const db = new DatabaseSync(path,{readOnly:true})
  try {
    const claims=db.prepare('SELECT task_id,slot_ms FROM one_shot_claim').all()
    assert.deepEqual(claims.map(r=>[r.task_id,r.slot_ms]),[[slot.taskId,slot.slotMs]])
    const exists=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='research_stop'").get()
    const stops=exists?db.prepare('SELECT task_id,slot_ms,mode,pipeline,dispatching FROM research_stop').all():[]
    assert.deepEqual(stops.map(r=>[r.task_id,r.slot_ms,r.mode,r.pipeline,r.dispatching]),veto===null?[]:[[slot.taskId,slot.slotMs,slot.mode,slot.pipeline,veto]])
  } finally {db.close()}
}
async function run(mode,sequence) {
  const {config,pipeline,claims}=await seed(`two-${mode}-${sequence}`)
  const slot=plan(pipeline,mode,950), list=draftList(pipeline,mode)
  const apps=new Set(), late=Promise.withResolvers(), calls=[]
  let signal
  function history() {
    const db=new DatabaseSync(`${config.stateFile}.knowledge.sqlite`,{readOnly:true})
    try {
      const rev=db.prepare("SELECT revision FROM research_source_revisions WHERE pipeline='@account-mode'").get()?.revision??0
      const runs=db.prepare('SELECT run_id,status,symbol,thesis,confidence FROM research_draft_runs WHERE mode=? AND pipeline=?').all(mode,pipeline)
      return {rev,runs}
    } finally {db.close()}
  }
  const open=async label=>{
    const services=new Map([[key,{runResearch(req){
      calls.push(label);signal=req.signal
      assert.equal(req.context.orderAuthority,false)
      req.ensureCurrent()
      return late.promise
    }}]])
    const app=await boot({...config,timedResearch:slot},{services})
    apps.add(app)
    if(mode==='broker-paper') assert.equal((await ok(app.call(`${prefix}/mode`,{method:'POST',body:{mode}}))).changed,true)
    assert.equal(app.tools.has('lb_execute_ticket'),false)
    return app
  }
  const close=async app=>{await dispose(app);apps.delete(app)}
  const status=app=>ok(action(app,list))
  const stop=report=>({...list,action:'research-slot-stop',confirm:'STOP_RESEARCH_SLOT',slotMs:slot.slotMs,stopRef:report.schedule.stopRef})
  const early=sequence==='before',abort=sequence==='owner-stop'
  const originalNow=Date.now
  try {
    // Delay only the observer's timer; the owner uses the actual wall and monotonic clocks.
    let observer
    try {Date.now=()=>originalNow()-30000; observer=await open('observer')} finally {Date.now=originalNow}
    const owner=await open('owner')
    const a=await status(observer),b=await status(owner)
    assert.deepEqual([a.schedule.state,b.schedule.state],['armed','armed'])
    assert.notEqual(a.schedule.stopRef,b.schedule.stopRef)
    assert.equal((await action(owner,stop(a))).status,409)
    if(early){
      assert.equal((await ok(action(observer,stop(a)))).status,'operator-stopped')
      const denied=await waitFor(owner,list,'denied')
      assert.equal(denied.schedule.code,'RESEARCH_STOPPED')
      assert.equal(denied.feedback,null);assert.deepEqual(denied.drafts,[])
      records(claims,slot,0)
    } else {
      const running=await waitFor(owner,list,'dispatching')
      assert.equal(running.feedback.awaiting,1)
      const other=await status(observer)
      assert.equal(other.schedule.state,'armed')
      assert.deepEqual([other.feedback.awaiting,other.feedback.unknown],[0,1])
      const denied=await action(observer,stop(a))
      assert.equal(denied.status,503,'waiting host must not claim a successful stop after another host dispatches')
      assert.equal(denied.json.error.code,'RESEARCH_STOP_UNCONFIRMED')
      assert.equal((await status(observer)).schedule.state,'stop-unconfirmed')
      await activity(observer,mode,pipeline,'denied','stop-unconfirmed')
      assert.equal((await action(observer,stop(a))).status,409)
      assert.equal(signal.aborted,false)
      assert.equal((await status(owner)).feedback.awaiting,1)
      records(claims,slot,null)
      if(abort){
        assert.equal((await ok(action(owner,stop(running)))).status,'operator-stopped')
        assert.equal(signal.aborted,true)
      }
      late.resolve(JSON.stringify(dto))
      const final=await waitFor(owner,list,abort?'operator-stopped':'draft-recorded')
      assert.equal(final.drafts.length,abort?0:1)
      assert.equal(final.feedback.stopped,Number(abort))
      assert.equal(final.feedback.unclassified,Number(!abort))
      assert.equal((await action(owner,stop(running))).status,409)
    }
    const before=history()
    assert.equal(before.runs.length,early?0:1)
    if(!early && !abort) {
      const [{run_id,status:state,...body}]=before.runs
      assert.equal(state,'pending');assert.deepEqual(body,dto)
      assert.equal((await status(owner)).drafts[0].runId,run_id)
    }
    await close(observer);await close(owner)
    const restarted=await open('restart'), persisted=await status(restarted)
    const expected=early||abort?'operator-stopped':'duplicate'
    assert.deepEqual(persisted.schedule,{slotMs:slot.slotMs,state:expected})
    // Returning to broker-paper requires a real fixture mode transition. The old revision cannot be read or reviewed.
    const switched=mode==='broker-paper'
    assert.deepEqual(history(),{rev:before.rev+Number(switched),runs:before.runs})
    assert.equal(persisted.drafts.length,early||abort||switched?0:1)
    if(switched&&!early&&!abort){
      const review={...list,action:'research-draft-review',runId:before.runs[0].run_id,review:'acknowledge',confirm:'REVIEW_RESEARCH_DRAFT'}
      assert.equal((await action(restarted,review)).status,409)
      assert.deepEqual(history().runs,before.runs)
    }
    if(early||switched) assert.equal(persisted.feedback,null)
    else {
      const f=persisted.feedback
      assert.deepEqual([f.total,f.awaiting,f.unknown,f.failed,f.stopped,f.unclassified],[1,0,0,0,Number(abort),Number(!abort)])
      if(!abort) {const {runId,...body}=persisted.drafts[0];assert.deepEqual(body,dto)}
    }
    assert.deepEqual((await ok(restarted.call(`${prefix}/snapshot`))).orders.rows,[])
    records(claims,slot,early?0:abort?1:null)
    assert.deepEqual(calls,early?[]:['owner'])
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
    console.log(mode,sequence,{calls:calls.length,restart:expected,drafts:persisted.drafts.length})
  } finally {
    late.resolve(''); for(const app of apps)await close(app)
  }
}
try {
  for(const mode of ['paper','broker-paper'])for(const sequence of ['complete','owner-stop','before'])await run(mode,sequence)
} finally {cleanup();assert.equal(existsSync(home()),false)}
console.log(process.version,'6/6; temporary root removed')
