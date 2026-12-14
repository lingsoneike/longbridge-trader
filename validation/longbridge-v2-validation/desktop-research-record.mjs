// Use the installed Cordis and record provider, never the user's profile.
// This process has no order service, no real key and no live model transport.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { buildWithFakeModel } from './research-fake-release.mjs'
import { buildResearchWindows } from '../longbridge-trader/scripts/build-research-windows.mjs'
import { draft, fixtureContext, offlineConfig } from './research-native-production-fetch-fixture.mjs'
import { researchCredentialScope } from '../longbridge-trader/lib/team/research-credential-worker.js'
import { bindTimedResearchHost } from '../longbridge-trader/lib/team/timed-research-host.js'
import { createKnowledgeStore } from '../longbridge-trader/lib/team/knowledge-store.js'
import { createKnowledgeReferences } from '../longbridge-trader/lib/team/knowledge-references.js'
import { createResearchDrafts } from '../longbridge-trader/lib/team/research-drafts.js'

assert(process.platform === 'win32' && process.versions.electron)
const load = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
const temp = realpathSync.native(tmpdir())
const root = mkdtempSync(join(temp, 'lb-record-proof-'))
const cwd = process.cwd()
for (const alias of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','DSH_HOME','TEMP','TMP','TMPDIR']) process.env[alias] = root
process.chdir(root)
assert.equal(homedir(), root)
const { Context } = load('@deepseek-ai/cordis')
const provider = load('@deepseek-ai/dsh-credentials-local').default
const ctx = new Context()
const db = new DatabaseSync(':memory:')
const release = randomUUID().replaceAll('-', '')
const stage = join(root, 'AppData', 'Local', 'LongbridgeResearch', release)
const mode = 'paper', pipeline = 'PL000001'
let completed = false
try {
  mkdirSync(dirname(stage), { recursive:true })
  const { sha256 } = await buildWithFakeModel(root, stage)
  const { endpoint, model, apiKey } = offlineConfig
  const runtime = { release, sha256, endpoint, model }
  const scope = researchCredentialScope(runtime, { mode, pipeline })
  assert.equal(dirname(scope.executable), stage)
  createKnowledgeStore(db)
  createKnowledgeReferences(db)
  const [{ id, version, ...card }] = fixtureContext.rules
  const drafts = createResearchDrafts(db, { resolve: () => ({ team:'CR000001', scopeVersion:'test-v1',
    symbols:fixtureContext.symbols, references:[{ id, version, card, state:'published' }] }) })
  const mount = () => ctx.plugin(provider, { path:join(root, 'synthetic.yaml'), dshHome:root, watch:false })
  const initial = mount()
  await initial
  let store = ctx.get('credentials')
  assert.ok(store)
  const fixtureHost = await import(pathToFileURL(join(root,'fixture-source','lib','team','timed-research-host.js')).href)
  const arm = async (taskId, researchRuntime=runtime, readTape, host=bindTimedResearchHost, expected='armed',slotMs=Date.now()+900) => {
    const rawPlan = { mode, pipeline, slotMs, taskId, maxLagMs:5000 }
    let timer
    const fiber = ctx.plugin({ name:'test-research-host', apply(child) {
      timer = host(child, { rawPlan, researchRuntime, readTape, paperOnly:true,
        effectiveMode:()=>mode, dbPath:join(root, 'claims.sqlite'), getDrafts:()=>drafts })
    } })
    await fiber
    const status = () => timer.status(pipeline, mode)
    assert.equal(status().state, expected, JSON.stringify(status()))
    return { status, fiber }
  }
  const settle = async ({status, fiber}) => {
    const end = Date.now()+26000
    while (['armed','claiming','dispatching'].includes(status().state) && Date.now()<end) await delay(40)
    const result = status()
    await fiber.dispose()
    return result
  }
  assert.equal((await store.describeRecord(scope.key)).configured, false)
  const armRules = name => arm(name,runtime,undefined,fixtureHost.bindTimedResearchHost)
  const absent = await settle(await armRules('absent'))
  assert.equal(absent.code, 'RESEARCH_CREDENTIAL_UNAVAILABLE', JSON.stringify(absent))
  assert.deepEqual(drafts.list(pipeline,mode).drafts, [])
  const set = key => store.modifyRecord(scope.key, async () => ({kind:'api-key', key}))
  await set(apiKey)
  const rotated = await armRules('rotation')
  await set('test-only-changed')
  assert.equal(rotated.status().code, 'RESEARCH_STOPPED', JSON.stringify(rotated.status()))
  await rotated.fiber.dispose()
  assert.deepEqual(readdirSync(join(stage, 'homes')), [])
  await set(apiKey)
  const replaced = await armRules('replace-provider')
  await initial.dispose()
  await mount()
  store = ctx.get('credentials')
  assert.equal((await store.describeRecord(scope.key)).configured, true)
  assert.equal(replaced.status().code, 'RESEARCH_STOPPED', JSON.stringify(replaced.status()))
  await replaced.fiber.dispose()
  assert.deepEqual(drafts.list(pipeline,mode).drafts, [])
  // A real production Host must reject a differently built v1 SDK even
  // with a valid synthetic credential. Only the paired fixture may run it.
  const wrongV1 = await settle(await arm('wrong-v1-build',runtime,undefined,bindTimedResearchHost,'denied'))
  assert.equal(wrongV1.code,'RESEARCH_RELEASE_UNAVAILABLE',JSON.stringify(wrongV1))
  assert.deepEqual(drafts.list(pipeline,mode).drafts,[])
  assert.deepEqual(readdirSync(join(stage, 'homes')),[])
  const result = await settle(await armRules('isolated'))
  assert.equal(result.state, 'draft-recorded', JSON.stringify(result))
  const { drafts:rows, feedback } = drafts.list(pipeline,mode)
  assert.equal(rows.length, 1)
  const { runId, ...projection } = rows[0]
  assert.match(runId, /^timed:[0-9a-f]{64}$/u)
  assert.deepEqual(projection, draft)
  assert.equal(feedback.insufficientData, 1)
  assert.equal(feedback.failed, 1)
  assert(!JSON.stringify({rows,feedback,result}).includes(apiKey))
  assert.deepEqual(readdirSync(join(stage, 'homes')), [])
  // Simulated open-session provider. It cannot read market data or activate
  // from a v1 record, even with an otherwise identical destination.
  const v2 = { ...runtime, tapeSymbol:'700.HK' }
  const address = researchCredentialScope(v2,{mode,pipeline}).key
  assert.notEqual(address,scope.key)
  let queries = 0
  function readTape(id, current, signal) {
    assert.equal(id,pipeline); assert.equal(current,mode); signal.throwIfAborted()
    const fetchedAt = Date.now(), second = Math.floor(fetchedAt/1000)*1000
    return { pipeline, mode, symbol:'700.HK', orderAuthority:false, state:++queries===1?'closed':'recent',
      session:'open', windowMs:60000, source:'longbridge-cli-trades', fetchedAt, validUntil:second+58000,
      ticks:[second-2000,second-1000].map(at=>({at,price:'10.500',volume:100,regular:true})) }
  }
  const claimCount = name => {
    const claims = new DatabaseSync(join(root,'claims.sqlite'), { readOnly:true })
    try { return claims.prepare('SELECT count(*) AS n FROM one_shot_claim WHERE task_id=?').get(name).n }
    finally { claims.close() }
  }
  assert.equal(claimCount('wrong-v1-build'),0)
  const mismatch = await settle(await arm('wrong-build',v2,readTape,bindTimedResearchHost,'denied'))
  assert.equal(mismatch.code,'RESEARCH_RELEASE_UNAVAILABLE')
  assert.equal(claimCount('wrong-build'),0)
  console.log('PASS: production Host rejected both mismatched versions before claim')
  // Real, unmodified Host and unmodified release in the temporary profile.
  // The disposable provider has no record at this address: no prompt is sent.
  const cleanId = randomUUID().replaceAll('-','')
  const cleanStage = join(dirname(stage),cleanId)
  const cleanBuild = buildResearchWindows(cleanStage)
  const cleanRules = { ...runtime, release:cleanId, sha256:cleanBuild.sha256 }
  const cleanRuntime = { ...cleanRules, tapeSymbol:v2.tapeSymbol }
  const missingRules = await settle(await arm('production-no-rules-key',cleanRules))
  assert.equal(missingRules.code,'RESEARCH_CREDENTIAL_UNAVAILABLE')
  assert.equal(claimCount('production-no-rules-key'),1)
  const cleanScope = researchCredentialScope(cleanRuntime,{mode,pipeline})
  assert.equal((await store.describeRecord(cleanScope.key)).configured,false)
  const missing = await settle(await arm('production-no-key',cleanRuntime,readTape))
  assert.equal(missing.code,'RESEARCH_CREDENTIAL_UNAVAILABLE')
  assert.equal(claimCount('production-no-key'),1)
  const alreadyClaimed=await settle(await arm('production-no-key',cleanRuntime,readTape,bindTimedResearchHost,'duplicate',missing.slotMs))
  assert.deepEqual(alreadyClaimed,{state:'duplicate',slotMs:missing.slotMs})
  assert.equal(claimCount('production-no-key'),1)
  assert.equal(queries,0)
  assert.deepEqual(readdirSync(join(cleanStage,'homes')),[])
  console.log('PASS: unmodified Host and matching temporary build reached both dedicated credential checks, missing records stopped before market read')
  const armFixture = (name,reader=readTape) => arm(name,v2,reader,fixtureHost.bindTimedResearchHost)
  const attempt = async name => settle(await armFixture(name))
  assert.equal((await attempt('no-v2')).code,'RESEARCH_CREDENTIAL_UNAVAILABLE')
  assert.equal(queries,0)
  await store.modifyRecord(address, async () => ({kind:'api-key',key:apiKey}))
  assert.equal((await attempt('closed')).code,'RESEARCH_TAPE_UNAVAILABLE')
  assert.equal(drafts.list(pipeline,mode).drafts.length,1)
  const recent = await attempt('recent')
  assert.equal(recent.state,'draft-recorded',JSON.stringify(recent))
  assert.deepEqual(await settle(await arm('recent',v2,readTape,fixtureHost.bindTimedResearchHost,'duplicate',recent.slotMs)),
    {state:'duplicate',slotMs:recent.slotMs})
  assert.equal(claimCount('recent'),1)
  assert.equal(queries,2)
  console.log('PASS: Cordis rebind after credential denial and after a draft reports only the original claim; no extra market read')
  const list = drafts.list(pipeline,mode)
  assert.equal(list.feedback.insufficientData,2)
  assert.equal(list.feedback.failed,5)
  assert.equal(list.drafts.length,2)
  assert.equal(list.drafts.filter(d=>d.historicalTape?.ticks.length===2).length,1)
  assert(!JSON.stringify(list).includes(apiKey))
  const asset = join(stage,'research-model-transport.js'), original = readFileSync(asset)
  const rulesDrift = await armRules('rules-changed-since-arm')
  writeFileSync(asset,'// incompatible fixture')
  const rejectedRules = await settle(rulesDrift)
  assert.equal(rejectedRules.code,'RESEARCH_RELEASE_UNAVAILABLE')
  assert.equal(claimCount('rules-changed-since-arm'),1)
  writeFileSync(asset,original)
  assert.deepEqual(await settle(await arm('rules-changed-since-arm',runtime,undefined,fixtureHost.bindTimedResearchHost,'duplicate',rejectedRules.slotMs)),
    {state:'duplicate',slotMs:rejectedRules.slotMs})
  assert.equal(claimCount('rules-changed-since-arm'),1)
  const drift = await armFixture('changed-since-arm')
  writeFileSync(asset,'// incompatible fixture')
  assert.equal((await settle(drift)).code,'RESEARCH_RELEASE_UNAVAILABLE')
  assert.equal(claimCount('changed-since-arm'),1)
  assert.equal(queries,2)
  writeFileSync(asset,original)
  const midRead = await armFixture('changed-during-read',(...args) => {
    writeFileSync(asset,'// incompatible fixture')
    return readTape(...args)
  })
  assert.equal((await settle(midRead)).code,'RESEARCH_RELEASE_UNAVAILABLE')
  assert.equal(claimCount('changed-during-read'),1)
  assert.equal(queries,3)
  assert.equal(drafts.list(pipeline,mode).drafts.length,2)
  assert.equal(drafts.list(pipeline,mode).feedback.failed,8)
  console.log('PASS: production Host refused fixture before claim; drift after arm or during tape read consumed exactly one claim each, no new draft')
  assert.deepEqual(readdirSync(join(stage, 'homes')), [])
  completed = true
  console.log('PASS: installed Cordis + disposable records: rotation, replacement, missing address and closed tape denied; distinct v1 and v2 SDK drafts with fake fetch and synthetic ticks only; no order service')
} finally {
  await ctx.fiber.dispose()
  db.close()
  process.chdir(cwd)
  assert.equal(realpathSync.native(root), root)
  assert.equal(dirname(root), temp)
  assert(basename(root).startsWith('lb-record-proof-'))
  if (completed && !readdirSync(join(stage,'homes')).length) rmSync(root, { recursive:true })
  else console.warn('Kept unconfirmed synthetic fixture under',root)
}
