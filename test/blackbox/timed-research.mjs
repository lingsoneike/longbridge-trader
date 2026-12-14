import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { boot, cleanup, gate, home } from './_env.mjs'
import { prefix, key, fake, dto, action, ok, dispose, seed, plan, draftList, activity, waitFor, runtime } from './_timed-research.mjs'
import { suite } from '../unit/_harness.mjs'

const s = suite('blackbox-timed-research')
for (const mode of ['paper', 'broker-paper']) s.test(`${mode}: the Host timer reaches authenticated draft review only`, async () => {
  const { config, pipeline, claims } = await seed(mode)
  const timedResearch = plan(pipeline, mode)
  let calls = 0
  const services = new Map([[key, { async runResearch(request) {
    calls++
    assert.deepEqual(Object.keys(request).sort(), ['context', 'ensureCurrent', 'mode', 'pipeline', 'runId', 'signal'])
    assert.equal(request.context.orderAuthority, false)
    assert.deepEqual(request.context.rules, [])
    assert.equal(Object.isFrozen(request), true)
    assert.equal(request.mode, mode)
    assert.equal(request.pipeline, pipeline)
    assert.equal(request.signal.aborted, false)
    request.ensureCurrent()
    return JSON.stringify(dto)
  } }]])
  const app = await boot({ ...config, timedResearch }, { services })
  const list = draftList(pipeline, mode)
  try {
    if (mode === 'broker-paper') {
      assert.equal(existsSync(claims), false)
      assert.equal(calls, 0)
      await activity(app,'paper',pipeline,'absent')
      await ok(app.call(`${prefix}/mode`, { method: 'POST', body: { mode } }))
    }
    await activity(app,mode,pipeline,'armed')
    const observe = app.tools.get('lb_observe')
    const query = { view:'tape', pipeline }
    const { data: tape } = JSON.parse(await observe.execute({ ...query, format:'json' },{}))
    assert.equal(tape.mode,mode)
    assert.equal(tape.symbol,dto.symbol)
    assert.equal(tape.state,'disabled')
    assert.equal(tape.diagnosis.usable,false)
    assert.ok(tape.diagnosis.blockers.includes('disabled'))
    assert.equal(tape.diagnosis.remainingMs,null)
    assert.equal(tape.orderAuthority,false)
    assert.match(await observe.execute(query,{}),/长桥 CLI 未启用/)
    await assert.rejects(observe.execute({ ...query, pipeline:'PL999999' },{}),/团队计划/)
    const premature = await action(app, { action: 'timed-research-run', pipeline, mode, slotMs: timedResearch.slotMs })
    assert.equal(premature.json?.ok, false)
    assert.equal(calls, 0)
    const armed = await ok(action(app, list))
    const { stopRef } = armed.schedule
    assert.match(stopRef,/^[0-9a-f-]{36}$/)
    assert.deepEqual(armed, { pipeline, mode, drafts: [], more: false, feedback: null,
      schedule: { slotMs: timedResearch.slotMs, state: 'armed', stopRef } })
    const data = await waitFor(app, list, 'draft-recorded')
    assert.equal((await action(app, stopRequest(armed))).status,409)
    assert.equal(data.drafts.length, 1)
    assert.equal(data.feedback.total, 1)
    assert.equal(data.feedback.unclassified, 1)
    assert.equal(calls, 1)
    const { runId, ...record } = data.drafts[0]
    assert.deepEqual(record, dto)
    const review = { ...list, action: 'research-draft-review', runId, review: 'acknowledge', confirm: 'REVIEW_RESEARCH_DRAFT' }
    gate.browser = false
    try {
      assert.equal((await action(app, list)).status, 403)
      assert.equal((await action(app, review)).status, 403)
    } finally { gate.browser = true }
    assert.deepEqual(await ok(action(app, review)), { runId, status: 'acknowledged' })
    assert.deepEqual((await ok(action(app, list))).drafts, [])
    assert.equal((await action(app, review)).status, 409)
    assert.equal(app.tools.has('lb_execute_ticket'), false)
    const claim = new DatabaseSync(claims, { readOnly: true })
    try { assert.equal(claim.prepare('SELECT count(*) AS n FROM one_shot_claim').get().n, 1) } finally { claim.close() }
    const snap = await ok(app.call(`${prefix}/snapshot`))
    assert.deepEqual(snap.orders.rows, [])
    assert.deepEqual(snap.teamActivity, await activity(app,mode,pipeline,'draft-recorded'))
  } finally { await dispose(app) }
  const restarted = await boot({ ...config, timedResearch }, { services })
  try {
    if (mode === 'broker-paper') await ok(restarted.call(`${prefix}/mode`, { method: 'POST', body: { mode } }))
    assert.deepEqual((await ok(action(restarted, list))).schedule, { slotMs: timedResearch.slotMs, state: 'duplicate' })
    await activity(restarted,mode,pipeline,'duplicate')
    assert.equal(calls, 1)
  } finally { await dispose(restarted) }
})

// A real process dies after authorization, with no DTO, abandon or unload.
// The only path passed back is inside the parent's disposable test root.
if (process.argv[2] === '--crash-during-research') {
  const { config, pipeline } = await seed('crash')
  const timedResearch = plan(pipeline,'paper')
  const services = new Map([[key, { runResearch(request) {
    request.ensureCurrent()
    assert.equal(request.context.orderAuthority,false)
    writeFileSync(join(process.env.TEMP,'started.json'),JSON.stringify({config,timedResearch}),{flag:'wx'})
    process.exit(74)
  } }]])
  await boot({...config,timedResearch},{services})
  await delay(8000)
  assert.fail('worker did not start')
}

s.test('cold restart after worker process loss: claim survives clock reversal, expired result stays unknown', async () => {
  const root=home()
  const child=spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--crash-during-research'],{
    timeout:20000,stdio:'inherit',windowsHide:true,env:{ELECTRON_RUN_AS_NODE:'1',SystemRoot:process.env.SystemRoot,
      HOME:root,USERPROFILE:root,TMP:root,TEMP:root,TMPDIR:root},
  })
  assert.equal(child.status,74)
  const {config,timedResearch}=JSON.parse(readFileSync(join(root,'started.json'),'utf8'))
  const {pipeline,slotMs}=timedResearch
  const path=`${config.stateFile}.research-claims.sqlite`
  const before=readFileSync(path)
  const original=Date.now
  let calls=0
  const services=new Map([[key,{runResearch(){ calls++; return JSON.stringify(dto) }}]])
  try {
    for (const [shift,worker] of [[1000,true],[-60000,true],[240000,false],[240000,true]]) {
      Date.now=()=>slotMs+shift
      const app=await boot({...config,timedResearch},worker?{services}:{})
      try {
        const data=await activity(app,'paper',pipeline,'duplicate')
        assert.deepEqual((await ok(app.call(`${prefix}/snapshot`))).teamActivity,data)
        const report=await ok(action(app,draftList(pipeline,'paper')))
        assert.deepEqual(report.schedule,{slotMs,state:'duplicate'})
        assert.deepEqual(report.drafts,[])
        assert.equal(report.feedback.total,1)
        assert.deepEqual([report.feedback.awaiting,report.feedback.unknown],[0,1])
        assert.equal(report.feedback.noTrade+report.feedback.insufficientData+report.feedback.failed,0)
      } finally { await dispose(app) }
    }
  } finally { Date.now=original }
  assert.equal(calls,0)
  assert.deepEqual(readFileSync(path),before)
})

s.test('a different task or slot is not recovered; an unreadable claim never arms or leaks details',async()=>{
  const {config,pipeline,claims}=await seed('unreadable')
  const past=plan(pipeline,'paper',-1000)
  const db=new DatabaseSync(claims)
  let calls=0
  const services=new Map([[key,{runResearch(){calls++;return JSON.stringify(dto)}}]])
  try {
    db.exec('CREATE TABLE one_shot_claim (task_id TEXT, slot_ms INTEGER, claimed_at_ms INTEGER, PRIMARY KEY(task_id,slot_ms)) STRICT')
    const insert=db.prepare('INSERT INTO one_shot_claim VALUES(?,?,?)')
    insert.run(past.taskId,past.slotMs-1,past.slotMs-1)
    insert.run('other',past.slotMs,past.slotMs)
    const app=await boot({...config,timedResearch:past},{services})
    try { await activity(app,'paper',pipeline,'stale') } finally { await dispose(app) }
    db.exec('BEGIN EXCLUSIVE')
    const blocked=await boot({...config,timedResearch:plan(pipeline,'paper',10000)},{services})
    db.exec('ROLLBACK')
    try {
      await activity(blocked,'paper',pipeline,'unknown','unverified')
      const result=await ok(action(blocked,draftList(pipeline,'paper')))
      assert.equal(result.schedule.state,'unknown')
      assert.equal(result.schedule.stopRef,undefined)
      assert.equal(result.feedback,null)
    } finally { await dispose(blocked) }
    assert.equal(db.prepare('SELECT count(*) AS n FROM one_shot_claim').get().n,2)
    assert.equal(calls,0)
  } finally { db.close() }
})

function stopRequest({mode,pipeline,schedule:{slotMs,stopRef}}) {
  return {action:'research-slot-stop',mode,pipeline,slotMs,stopRef,confirm:'STOP_RESEARCH_SLOT'}
}
for (const mode of ['paper','broker-paper']) s.test(`${mode}: scoped operator veto survives restart without a claim or order`, async () => {
  const {config,pipeline,claims}=await seed(`veto-${mode}`)
  const timedResearch=plan(pipeline,mode,10000), list=draftList(pipeline,mode)
  let calls=0
  const services=new Map([[key,{runResearch(){calls++;return JSON.stringify(dto)}}]])
  const open=async()=>{
    const app=await boot({...config,timedResearch},{services})
    if(mode==='broker-paper') await ok(app.call(`${prefix}/mode`,{method:'POST',body:{mode}}))
    return app
  }
  const first=await open()
  let stale
  try { stale=stopRequest(await ok(action(first,list))) } finally { await dispose(first) }
  const app=await open()
  try {
    const request=stopRequest(await ok(action(app,list)))
    assert.notEqual(stale.stopRef,request.stopRef)
    const report=await activity(app,mode,pipeline,'armed')
    assert(!JSON.stringify(report).includes(request.stopRef))
    const snapshot=await ok(app.call(`${prefix}/snapshot`))
    assert(!JSON.stringify(snapshot).includes(request.stopRef))
    gate.browser=false
    try { assert.equal((await action(app,request)).status,403) } finally { gate.browser=true }
    assert.equal((await action(app,{...request,confirm:null})).status,400)
    for(const altered of [stale,{slotMs:request.slotMs+1},{mode:'live'},{stopRef:null}]) {
      assert.equal((await action(app,{...request,...altered})).status,409)
    }
    assert.equal(existsSync(claims),false)
    const result=await Promise.all([action(app,request),action(app,request)])
    assert.deepEqual(result.map(r=>r.status).sort(),[200,409])
    assert.deepEqual(result.find(r=>r.status===200).json.data,{mode,pipeline,slotMs:request.slotMs,status:'operator-stopped'})
    await activity(app,mode,pipeline,'stopped')
  } finally { await dispose(app) }
  const restarted=await open()
  try {
    assert.ok(Date.now()<timedResearch.slotMs)
    await activity(restarted,mode,pipeline,'stopped')
    const record=await ok(action(restarted,list))
    assert.deepEqual(record.schedule,{slotMs:timedResearch.slotMs,state:'operator-stopped'})
    assert.equal(record.feedback,null)
    assert.equal(calls,0)
    assert.deepEqual((await ok(restarted.call(`${prefix}/snapshot`))).orders.rows,[])
    const db=new DatabaseSync(claims,{readOnly:true})
    try {
      assert.equal(db.prepare('SELECT dispatching FROM research_stop').get().dispatching,0)
      assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='one_shot_claim'").get(),undefined)
    } finally { db.close() }
  } finally { await dispose(restarted) }
})

s.test('operator stop while worker is pending aborts, keeps claim and rejects the late draft',async()=>{
  const {config,pipeline,claims}=await seed('stop-during')
  const timedResearch=plan(pipeline,'paper'), list=draftList(pipeline,'paper')
  let signal
  const late=Promise.withResolvers()
  const services=new Map([[key,{runResearch(req){signal=req.signal;return late.promise}}]])
  const app=await boot({...config,timedResearch},{services})
  try {
    const running=await waitFor(app,list,'dispatching')
    assert.deepEqual([running.feedback.awaiting,running.feedback.unknown],[1,0])
    const request=stopRequest(running)
    await ok(action(app,request))
    assert.equal(signal.aborted,true)
    late.resolve(JSON.stringify(dto))
    const result=await waitFor(app,list,'operator-stopped')
    assert.deepEqual(result.drafts,[])
    assert.equal(result.feedback.stopped,1)
    const db=new DatabaseSync(claims,{readOnly:true})
    try {
      assert.equal(db.prepare('SELECT dispatching FROM research_stop').get().dispatching,1)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM one_shot_claim').get().n,1)
    } finally { db.close() }
  } finally { late.resolve(''); await dispose(app) }
  const restarted=await boot({...config,timedResearch})
  try {
    await activity(restarted,'paper',pipeline,'stopped')
    assert.equal((await ok(action(restarted,list))).feedback.stopped,1)
  } finally { await dispose(restarted) }
})

s.test('failure recording blocked before BEGIN leaves no live receiver or invented technical failure',async()=>{
  const {config,pipeline}=await seed('failed-log')
  const timedResearch=plan(pipeline,'paper'), list=draftList(pipeline,'paper')
  const db=new DatabaseSync(`${config.stateFile}.knowledge.sqlite`)
  let calls=0
  const response=Promise.withResolvers()
  const services=new Map([[key,{runResearch(){ calls++; return response.promise }}]])
  const app=await boot({...config,timedResearch},{services})
  try {
    assert.equal((await waitFor(app,list,'dispatching')).feedback.awaiting,1)
    db.exec('BEGIN IMMEDIATE')
    response.reject(new Error('PRIVATE_FAILURE'))
    // Keep the writer lock through the timer catch and best-effort abandon.
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(db.prepare('SELECT count(*) AS n FROM research_feedback').get().n,0)
    db.exec('ROLLBACK')
    const result=await ok(action(app,list))
    assert.equal(result.schedule.state,'denied')
    assert.deepEqual(result.drafts,[])
    assert.deepEqual([result.feedback.total,result.feedback.awaiting,result.feedback.failed,result.feedback.unknown],[1,0,0,1])
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE_FAILURE|grant_hash|timed:/)
    assert.equal(db.prepare('SELECT count(*) AS n FROM research_feedback').get().n,0)
  } finally { db.close(); response.resolve(''); await dispose(app) }
  const restarted=await boot({...config,timedResearch},{services})
  try {
    const after=await ok(action(restarted,list))
    assert.equal(after.schedule.state,'duplicate')
    assert.equal(after.feedback.unknown,1)
    assert.equal(calls,1)
  } finally { await dispose(restarted) }
})

s.test('storage contention cancels in memory but cannot report durable success',async()=>{
  const {config,pipeline,claims}=await seed('stop-busy')
  const timedResearch=plan(pipeline,'paper',10000), list=draftList(pipeline,'paper')
  const services=new Map([[key,{runResearch(){assert.fail('must not dispatch')}}]])
  const app=await boot({...config,timedResearch},{services})
  const db=new DatabaseSync(claims)
  try {
    const request=stopRequest(await ok(action(app,list)))
    db.exec('BEGIN IMMEDIATE')
    assert.equal((await action(app,request)).status,503)
    db.exec('ROLLBACK')
    assert.equal((await ok(action(app,list))).schedule.state,'stop-unconfirmed')
    await activity(app,'paper',pipeline,'denied','stop-unconfirmed')
    assert.equal((await action(app,request)).status,409)
  } finally { db.close(); await dispose(app) }
})

s.test('missing worker, unreviewed plan fields, and unload never claim a slot', async () => {
  const { config, pipeline, claims } = await seed('unavailable')
  const list = draftList(pipeline, 'paper')
  const timedResearch = plan(pipeline, 'paper', 1000)
  const app = await boot({ ...config, timedResearch })
  try {
    assert.equal((await ok(action(app, list))).schedule?.state, 'worker-unavailable')
    await activity(app,'paper',pipeline,'unavailable')
  } finally { await dispose(app) }
  let calls = 0
  const services = new Map([[key, { runResearch() { calls++; return JSON.stringify(dto) } }]])
  const invalid = await boot({ ...config, timedResearch: { ...timedResearch, command: 'not a plan field' } }, { services })
  try {
    assert.equal((await ok(action(invalid, list))).schedule, undefined)
    await activity(invalid,'paper',pipeline,'invalid')
  } finally { await dispose(invalid) }
  const next = await boot({ ...config, timedResearch }, { services })
  try { assert.equal((await ok(action(next, list))).schedule?.state, 'armed') } finally { await dispose(next) }
  await delay(Math.max(0, timedResearch.slotMs - Date.now()) + 60)
  assert.equal(calls, 0)
  assert.equal(existsSync(claims), false)
})

s.test('a replaced worker cannot persist the output of the old worker', async () => {
  const { config, pipeline } = await seed('replacement')
  const list = draftList(pipeline, 'paper')
  const timedResearch = plan(pipeline, 'paper', 250)
  let finish
  const services = new Map([[key, { runResearch() { return new Promise(resolve => { finish = resolve }) } }]])
  const app = await boot({ ...config, timedResearch }, { services })
  try {
    await waitFor(app, list, 'dispatching')
    await activity(app,'paper',pipeline,'dispatching')
    assert.equal(typeof finish, 'function')
    services.set(key, { runResearch() { assert.fail('a replacement worker must not run') } })
    finish(JSON.stringify(dto))
    const data = await waitFor(app, list, 'denied')
    assert.equal(data.schedule.code, 'RESEARCH_SCOPE_UNAVAILABLE')
    await activity(app,'paper',pipeline,'denied','scope')
    assert.deepEqual(data.drafts, [])
  } finally { await dispose(app) }
})

s.test('a dedicated release never falls back to an ambient worker or environment reference', async () => {
  const { config, pipeline, claims } = await seed('private-worker')
  const list = draftList(pipeline, 'paper')
  let calls = 0
  const services = new Map([[key, { runResearch() { calls++; return JSON.stringify(dto) } }]])
  for (const [researchRuntime, expected] of [[runtime, 'worker-unavailable'],
    [{ ...runtime, command: 'not allowed' }, 'runtime-invalid'], [null, 'runtime-invalid']]) {
    const app = await boot({ ...config, researchRuntime, timedResearch: plan(pipeline, 'paper') }, { services })
    try { assert.equal((await ok(action(app, list))).schedule.state, expected) } finally { await dispose(app) }
  }
  assert.equal(existsSync(claims), false)
  assert.equal(calls, 0)
})

for (const kind of ['rules','tape']) s.test(`unverified ${kind} release is rejected before arming, without a claim, credential lookup or ambient worker`, async () => {
  const { config, pipeline, claims } = await seed(`wrong-${kind}-release`)
  let calls = 0
  const services = new Map([[key, { runResearch() { calls++ } }], ['credentials', { readRecord() { calls++ } }]])
  const app = await boot({ ...config, researchRuntime:kind === 'rules' ? runtime : { ...runtime, tapeSymbol:dto.symbol },
    timedResearch:plan(pipeline, 'paper', 5000) }, { services })
  try {
    await activity(app,'paper',pipeline,'denied','release')
    const data = await ok(action(app, draftList(pipeline, 'paper')))
    assert.equal(data.schedule.code, 'RESEARCH_RELEASE_UNAVAILABLE')
    assert.equal(data.feedback, null)
    assert.deepEqual(data.drafts, [])
    assert.equal(existsSync(claims), false)
    assert.equal(calls, 0)
  } finally { await dispose(app) }
})

try {
  await s.run()
  assert.deepEqual(fake.state.submitted, [])
  assert.deepEqual(fake.state.cancelled, [])
} finally { fake.restore(); cleanup() }
