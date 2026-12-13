// End-to-end management and refusal contracts using the real registered tools
// and admitted HTTP panel. No broker connection or real credentials.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from '../unit/_harness.mjs'
import { boot,home,cleanup,gate } from './_env.mjs'
import { normalizeTeamSpec } from '../../lib/team/spec.js'
const now=Date.parse('2026-11-30T10:00:00+08:00')
const raw={apiVersion:'team/v2',kind:'TradingTeam',metadata:{pipeline:'PL000001',generation:1},spec:{mode:'paper',pool:'short',currency:'HKD',capital:60000,symbols:['700.HK'],schedule:{timezone:'Asia/Hong_Kong',everyMinutes:30,pilotUntil:'2026-12-02T16:00:00+08:00'},runtime:{requireCycle:true,leaseSeconds:300},risk:{maxOrderNotional:10000,maxDailyNotional:20000,maxOrdersPerDay:2,maxOrdersPerCycle:1,maxMarketDataAgeMs:60000,minThesisChars:4,minEvidence:1}}}
const spec=normalizeTeamSpec(raw), app=await boot({mode:'paper',testNow:now,stateFile:join(home(),'runtime-state.json'),teamPilotSpecs:[raw],useCli:false,publicQuotes:false,verifyEvidence:false})
const s=suite('blackbox-team-runtime')
const action=body=>app.call('/api/longbridge-trader/action',{method:'POST',body})
const tool=(name,args)=>app.tools.get(name).execute(args,{})
let crewToken
s.test('managed pipeline creation uses panel; tools cannot open a new crew',async()=>{const res=await action({action:'pipeline-create',pipeline:{name:'pilot',theme:'pilot',pool:'short',capital:60000,currency:'HKD',symbols:['700.HK'],markets:['HK']}});assert.equal(res.status,200,res.text);assert.equal(res.json.data.pipeline.id,spec.pipeline);await assert.rejects(()=>tool('lb_crew',{action:'open',pipeline:spec.pipeline}),/HUMAN_ONLY/);const opened=await action({action:'crew-open',pipeline:spec.pipeline});assert.equal(opened.status,200,opened.text);crewToken=opened.json.data.brief.match(/crew="([A-F0-9]+)"/)?.[1];assert.ok(crewToken)})
s.test('paused proposal blocked; unadmitted activation refused; digest checked',async()=>{const args={role:'short',pipeline:spec.pipeline,crew:crewToken,symbol:'700.HK',side:'buy',quantity:100,orderType:'MO',thesis:'测试理由',confidence:0.8};await assert.rejects(()=>tool('lb_propose',args),/TEAM_PAUSED/);gate.admitted=false;try{const denied=await action({action:'team-pilot-activate',pipeline:spec.pipeline,confirm:'ACTIVATE_PAPER',digest:spec.digest});assert.notEqual(denied.status,200)}finally{gate.admitted=true}const wrong=await action({action:'team-pilot-activate',pipeline:spec.pipeline,confirm:'ACTIVATE_PAPER',digest:'wrong'});assert.notEqual(wrong.status,200);const active=await action({action:'team-pilot-activate',pipeline:spec.pipeline,confirm:'ACTIVATE_PAPER',digest:spec.digest});assert.equal(active.status,200,active.text);assert.equal(active.json.data.status,'active')})
s.test('cycle management is human-only and proposals require an active lease',async()=>{
  const args={role:'short',pipeline:spec.pipeline,crew:crewToken,symbol:'700.HK',side:'buy',quantity:100,orderType:'MO',thesis:'测试理由',confidence:0.8}
  await assert.rejects(()=>tool('lb_propose',args),/TEAM_CYCLE/)
  const inspect=await action({action:'team-pilot-inspect',pipeline:spec.pipeline});assert.equal(inspect.status,200,inspect.text);assert.equal(inspect.json.data.schedule.state,'unverified')
  gate.admitted=false;try{assert.notEqual((await action({action:'team-cycle-start',pipeline:spec.pipeline,digest:spec.digest})).status,200)}finally{gate.admitted=true}
  const wrong=await action({action:'team-cycle-start',pipeline:spec.pipeline,digest:'wrong'});assert.notEqual(wrong.status,200)
  const started=await action({action:'team-cycle-start',pipeline:spec.pipeline,digest:spec.digest});assert.equal(started.status,200,started.text);assert.equal(started.json.data.cycle.state,'running');assert.equal(started.json.data.context.pipeline,spec.pipeline);assert.ok(!JSON.stringify(started.json.data).includes(crewToken))
  const fence=started.json.data.cycle.fence
  assert.notEqual((await action({action:'team-cycle-start',pipeline:spec.pipeline,digest:spec.digest})).status,200)
  assert.notEqual((await action({action:'team-cycle-heartbeat',pipeline:spec.pipeline,fence:fence+1})).status,200)
  assert.equal((await action({action:'team-cycle-heartbeat',pipeline:spec.pipeline,fence})).status,200)
  const done=await action({action:'team-cycle-finish',pipeline:spec.pipeline,fence});assert.equal(done.status,200,done.text);assert.equal(done.json.data.cycle.reason,'no-intent')
  await assert.rejects(()=>tool('lb_propose',args),/TEAM_CYCLE/)
  const snap=await app.call('/api/longbridge-trader/snapshot');assert.equal(snap.status,200,snap.text);assert.equal(snap.json.data.teamPilots[0].cycle.state,'done')
  assert.notEqual((await action({action:'team-cycle-start',pipeline:spec.pipeline,digest:spec.digest})).status,200)
})
s.test('read-only tools still allow an admitted operator to activate, open and end an empty paper cycle', async () => {
  const stateFile = join(home(), 'readonly-runtime-state.json')
  const readonly = await boot({
    mode: 'paper', paperOnly: true, toolExposure: 'read-only', testNow: now,
    stateFile,
    paperFile: join(home(), 'readonly-runtime-paper.json'),
    pipelinesFile: join(home(), 'readonly-runtime-pipelines.json'),
    crewsFile: join(home(), 'readonly-runtime-crews.json'),
    teamPilotSpecs: [raw], watchdog: { enabled: false },
  })
  try {
    assert.equal(readonly.tools.size, 9)
    assert.ok(readonly.tools.has('lb_panel_request'))
    for (const name of ['lb_propose', 'lb_review', 'lb_execute_ticket', 'lb_crew']) assert.ok(!readonly.tools.has(name))
    const run = async (action, fields = {}) => {
      const res = await readonly.call('/api/longbridge-trader/action', { method: 'POST', body: { action, pipeline: spec.pipeline, ...fields } })
      assert.equal(res.status, 200, res.text)
      return res.json.data
    }
    const created = await run('pipeline-create', { pipeline: { name: 'read-only pilot', theme: 'pilot', pool: 'short', capital: 60000, currency: 'HKD', symbols: ['700.HK'], markets: ['HK'] } })
    assert.equal(created.pipeline.id, spec.pipeline)
    await run('crew-open')
    const deployment = await run('team-pilot-inspect')
    assert.equal(deployment.state, 'ready-for-human-activation')
    assert.deepEqual(deployment.blockers, [])
    assert.equal(deployment.schedule.automatic, false)
    const activated = await run('team-pilot-activate', { confirm: 'ACTIVATE_PAPER', digest: spec.digest })
    assert.equal(activated.status, 'active')
    const { cycle } = await run('team-cycle-start', { digest: spec.digest })
    assert.equal(cycle.state, 'running')
    const finished = await run('team-cycle-finish', { fence: cycle.fence })
    assert.equal(finished.cycle.state, 'done')
    assert.equal(finished.cycle.reason, 'no-intent')
    const paused = await run('team-pilot-pause')
    assert.equal(paused.status, 'paused')
  } finally {
    await readonly.stop()
    await readonly.close()
  }
  const cli = fileURLToPath(new URL('../../scripts/teamctl.mjs', import.meta.url))
  const readReport = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--db', `${stateFile}.teams.sqlite`], { encoding: 'utf8' }))
  const [row] = readReport('status')
  assert.equal(row.config.digest, spec.digest)
  assert.equal(row.config.status, 'paused')
  assert.equal(row.unresolved, 0)
  assert.deepEqual(row.recent, [])
  const { cycles } = readReport('cycle-report', '--pipeline', spec.pipeline)
  assert.equal(cycles.length, 1)
  assert.equal(cycles[0].state, 'done')
  assert.equal(cycles[0].reason, 'no-intent')
  assert.deepEqual(cycles[0].tickets, [])
})
try{await s.run()}finally{await app.stop();await app.close();cleanup()}
