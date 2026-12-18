import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { boot, cleanup, gate, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { addPair, trialLedger } from '../trial-ledger.mjs'

const fake = installFakeBroker()
const paperFile = join(home(),'trial-paper.json'), learningFile = join(home(),'model.json')
const paperCredentialsFile = join(home(),'fake-paper.json')
const ledger = JSON.stringify(trialLedger().state)
writeFileSync(paperFile,ledger)
writeFileSync(paperCredentialsFile,JSON.stringify({appKey:'fake',appSecret:'fake',accessToken:fakeToken('paper')}))
const config = {mode:'paper',paperOnly:true,allowBrokerPaperReadOnly:true,allowBrokerPaperOrders:false,
  paperCredentialsFile,learningFile,paperFile,watchdog:{enabled:false},toolExposure:'read-only'}
const route = '/api/longbridge-trader/'
let app
const post = (body, path='action') => app.call(route+path,{method:'POST',headers:{'x-longbridge-operator':'1'},body})
const observe = async (view='trial') => JSON.parse(await app.tools.get('lb_observe').execute({view,format:'json'},{})).data
const describe = () => app.tools.get('lb_observe').execute({view:'trial'}, {})
const preview = {action:'paper-trial-preview',mode:'paper'}
const read = {action:'paper-trial-read',mode:'paper'}
const vote = (token,change='apply') => ({action:'paper-trial-confirm',mode:'paper',token,change,
  confirm:change==='apply'?'APPLY_PAPER_TRIAL':'REVERT_PAPER_TRIAL'})
async function ok(body,path) {
  const result=await post(body,path)
  assert.equal(result.status,200,result.json?.error?.code)
  return result.json.data
}
async function close() { if(app){await app.stop(); await app.close(); app=null} }
const bjTime = text => Date.parse(`${text}+08:00`)
// Independent synthetic outcomes: a loss sells at 99 (pnl -3, cash -3); a win
// sells at 105 (pnl +3, cash +6 relative to the loss, i.e. +3 net for the round).
const F5_LOSS = Object.freeze({ before: 0.860256, after: 0.808201 })
const F5_WIN = Object.freeze({ before: 0.005256, after: 0.010201 })
function f5Round(paper, index, { at, win = false }) {
  addPair(paper, index, bjTime(at))
  const [buy, sell] = paper.state.orders.slice(-2)
  assert.equal(buy.createdAt, new Date(bjTime(at)).toISOString())
  if (win) {
    sell.avgFillPrice = sell.notional = 105
    sell.realizedPnl = 3
    paper.state.cash.HKD += 6
  }
}
function f5Ledger(rounds = []) {
  const paper = trialLedger()
  rounds.forEach((round, i) => f5Round(paper, i + 31, round))
  return paper
}
function s5Ledger({ swapWins = false } = {}) {
  const paper = trialLedger()
  const start = bjTime('2026-12-07T10:00:00')
  for (let i = 0; i < 501; i++) {
    addPair(paper, 31 + i, start + Math.max(i - 1, 0) * 60000)
    const [buy, sell] = paper.state.orders.slice(-2)
    if (i === 0) buy.createdAt = new Date(start - 7 * 86400000).toISOString()
    if (i === 1) buy.symbol = sell.symbol = '9988.HK'
    if (swapWins ? (i === 0 || (i >= 2 && i <= 313)) : (i >= 1 && i <= 313)) {
      sell.avgFillPrice = sell.notional = 105
      sell.realizedPnl = 3
      paper.state.cash.HKD += 6
    }
  }
  return paper
}
const F5_EARLY = [
  { at: '2026-11-29T13:00:00.000' },
  { at: '2026-11-29T13:01:00.000' },
]
const F5_CHANGE_WEEK = [
  ...F5_EARLY,
  ...['10:00','10:01','10:02','10:03'].map(t => ({ at: `2026-11-30T${t}:00.000` })),
  ...['10:00','10:01','10:02','10:03'].map(t => ({ at: `2026-12-07T${t}:00.000`, win: true })),
  { at: '2026-12-14T10:00:00.000' },
  { at: '2026-12-21T10:00:00.000', win: true },
  { at: '2026-12-28T10:00:00.000' },
]
const F5_EIGHT_WEEKS = [
  ...F5_CHANGE_WEEK,
  { at: '2027-01-04T10:00:00.000' },
  { at: '2027-01-11T10:00:00.000', win: true },
  { at: '2027-01-18T10:00:00.000', win: true },
]
const f5Weeks = (mondays, phases, cells = {}) => mondays.map((monday, i) => ({
  monday, current: i === mondays.length - 1, phase: phases[i],
  ...(cells[i] ?? { n: 0, decisionDays: 0, symbols: 0, before: null, after: null }),
}))
const f5Cell = (n, value) => ({ n, decisionDays: 1, symbols: 1, ...value })
const weekLines = text => text.split('\n').filter(line => /^决策周 \d{4}-\d{2}-\d{2}：/.test(line))
const covExpected = (mondays, cells = {}, prior = [0, 0, 0, 0]) => {
  const weeks = mondays.map((monday, i) => {
    const [n = 0, training = 0, reserved = 0, overlaps = 0] = cells[i] ?? []
    return { monday, current: i === 7, n, training, reserved, overlaps }
  })
  return {
    weeks,
    prior: { n: prior[0], training: prior[1], reserved: prior[2], overlaps: prior[3] },
    weeksWithSamples: weeks.filter(week => week.n > 0).length,
  }
}
function assertCoverage(view, expected, text, label = 'sampleCoverage') {
  const coverage = view?.sampleCoverage
  assert.ok(coverage && typeof coverage === 'object' && !Array.isArray(coverage),
    `${label}: public report must carry sampleCoverage`)
  // One deep comparison also enforces the public shape: unexpected fields on
  // coverage, a week row or prior fail just as wrong counters or Mondays do.
  assert.deepEqual(coverage, expected, `${label}: unexpected sampleCoverage for the current Beijing eight-week window`)

  // The bucket totals must conserve the same global retained sample and the
  // same global training/holdout/overlap projection; there is no per-week split.
  const totals = { n: coverage.prior.n }
  for (const key of ['training', 'reserved', 'overlaps']) totals[key] = coverage.prior[key]
  for (const week of coverage.weeks) for (const key of Object.keys(totals)) totals[key] += week[key]
  assert.equal(totals.n, view.samples, `${label}: weeks plus prior must conserve the retained sample count`)
  for (const key of ['training', 'reserved', 'overlaps']) {
    assert.equal(totals[key], view.quality?.[key], `${label}: weeks plus prior must conserve quality.${key}`)
  }
  if (text !== undefined) {
    const inWindow = expected.weeks.reduce((sum, week) => sum + week.n, 0)
    const nonEmpty = expected.weeks.filter(week => week.n > 0).length
    const current = expected.weeks[7].n, earlier = expected.prior.n
    assert.match(text, /按北京(?:时间)?买入决策周/, `${label}: text must say scheduling is by Beijing buy decision week`)
    assert.match(text, new RegExp(`最近八周有\\s*${nonEmpty}\\s*周共\\s*${inWindow}\\s*个有效回合`),
      `${label}: text must state how many of the last eight weeks have samples and their total rounds`)
    assert.match(text, new RegExp(`本周\\s*${current}\\s*（未完）`),
      `${label}: text must state this week's count and that the week is unfinished`)
    assert.match(text, new RegExp(`另有\\s*${earlier}\\s*个更早回合仍在样本中`),
      `${label}: text must state retained rounds decided before the eight-week window`)
    assert.match(text, /留出是预分[，,]?不等于独立验证/, `${label}: text must distinguish holdout pre-split from independent validation`)
    assert.match(text, /空周[^。\n]*(?:不表示|不代表|不等于|不能推断|不推断|无法推断)[^。\n]*(?:没有交易|未交易|未运行|持续在线|零收益)/,
      `${label}: text must not turn an empty week into a trading or uptime claim`)
    assert.match(text, /(?:零收益|没有收益|无收益|收益为零|不盈利|没有盈利|无盈利)/,
      `${label}: text must not imply an empty week means zero return`)
  }
}
const wall=Date.now
// Pin the initial fixture clock instead of the host wall clock: the suite must
// not depend on today's date, and a caller may already have preset Date.now.
let fixtureTime=Date.parse('2026-12-18T14:20:00+08:00')
Date.now=()=>fixtureTime
try {
  app=await boot(config)
  const baseline=await observe('learning')
  const timed=await ok(preview)
  assert.equal(timed.expiresAt,fixtureTime+120000)
  fixtureTime=timed.expiresAt-1
  assert.equal((await ok(read)).token,undefined)
  fixtureTime++
  assert.equal((await post(vote(timed.token))).status,409)
  fixtureTime--
  assert.equal((await post(vote(timed.token))).status,400)
  for(const lookup of [observe,()=>ok(read)]) {
    const pending=await ok(preview)
    fixtureTime=pending.expiresAt
    assert.equal((await lookup()).token,undefined)
    fixtureTime-=1000
    assert.equal((await post(vote(pending.token))).status,400)
  }
  assert(!existsSync(learningFile+'.paper-trial.sqlite'))
  const original=readFileSync(paperFile,'utf8'), other=JSON.parse(original)
  other.orders[0].evidenceSnapshot[0].verified=false
  const changed=JSON.stringify(other)
  const stale=await ok(preview)
  writeFileSync(paperFile,changed)
  const stopped=await post(vote(stale.token))
  assert.equal(stopped.status,409,'a disk-only evidence change must stop approval')
  assert.equal(stopped.json.error.code,'TRIAL_CHANGED')
  assert.equal((await observe('evaluation')).code,'DIVERGED')
  for(const view of [await observe(),await ok(read),await ok(preview)]) {
    assert.equal(view.code,'LEDGER'); assert.equal(view.samples,null)
    assert.equal(view.canApply || view.canRevert,false)
    assert.equal('sampleCoverage' in view,false,'unavailable ledger must not carry stale coverage')
    assert.doesNotMatch(JSON.stringify(view),/candidate|token|PRIVATE|700\.HK/)
  }
  const damagedText=await describe()
  assert.match(damagedText,/暂时无法核对账本/)
  assert.doesNotMatch(damagedText,/最近八周有|按北京(?:时间)?买入决策周/)
  assert.equal(readFileSync(paperFile,'utf8'),changed)
  writeFileSync(paperFile,original)
  assert.equal((await post(vote(stale.token))).status,400)
  for(const view of ['evaluation','trial','report','watch']) {
    const current=await ok(preview)
    writeFileSync(paperFile,'{')
    const data=await observe(view)
    if(view==='report') assert.equal(data.available,false)
    else if(view==='watch') assert.equal(data.unavailable,true)
    else assert.equal(data.code,view==='trial'?'LEDGER':'DIVERGED')
    writeFileSync(paperFile,original)
    assert.equal((await post(vote(current.token))).status,400,'observed failure must not revive after restoration')
  }
  fixtureTime=Date.parse('2026-12-20T23:59:00+08:00')
  const fixedPanel=(await app.call(route+'snapshot')).json.data
  assert.ok(Buffer.byteLength(JSON.stringify(fixedPanel.simulationWatch),'utf8')>24000,
    'fixed Sunday watch source must exceed the tool budget')
  const fixedCurrent=await ok(preview)
  writeFileSync(paperFile,'{')
  const fixedRaw=await app.tools.get('lb_observe').execute({view:'watch',format:'json'},{})
  const fixedWatch=JSON.parse(fixedRaw).data
  assert.equal(fixedWatch.unavailable,true,'fixed Sunday oversized watch must be unavailable')
  assert.equal('pending' in fixedWatch,false,'fixed Sunday damaged watch must not report pending')
  assert.ok(Buffer.byteLength(fixedRaw,'utf8')<=24000,'fixed Sunday damaged watch must fit the tool budget')
  writeFileSync(paperFile,original)
  assert.equal((await post(vote(fixedCurrent.token))).status,400,
    'restored ledger must not revive the fixed Sunday confirmation')
  assert(!existsSync(learningFile+'.paper-trial.sqlite'))
  gate.browser=false
  assert.equal((await post(preview)).status,403)
  gate.browser=true
  const {token,expiresAt,...publicView}=await ok(preview)
  assert.ok(token && expiresAt && publicView.canApply)
  assert.deepEqual(await observe(), publicView)
  assert.equal(publicView.quality.training,21)
  assert.equal(publicView.quality.reserved,9)
  const text = await describe()
  assertCoverage(publicView, covExpected(
    ['2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14'],
    {}, [30,21,9,0]), text, 'initial read on 2026-12-20')
  assert.match(text,/训练 21，留出 9/)
  assert.match(text,/样本集中/)
  assert.match(text,/历史验证 9/)
  assert.doesNotMatch(text,/PRIVATE|P000|700.HK|token|inputDigest/)
  assert(!text.includes(token))
  assert.deepEqual(await ok(read),{ ...publicView, readOnly:false })
  assert.equal((await post({...read,token})).status,400)
  assert.doesNotMatch(JSON.stringify(publicView),/PRIVATE|P000|700.HK/)
  assert.equal(app.tools.has('lb_learn'),false)
  const snap=(await app.call(route+'snapshot')).json.data
  assert.equal(snap.paperTrialAvailable,true)
  assert(!JSON.stringify(snap).includes(token))
  assert.equal((await post({...vote(token),candidate:{}})).status,400)
  assert.equal((await post({...vote(token),confirm:''})).status,400)
  for (const [label, body] of [['read', read], ['preview', preview], ['confirm', vote(token)]]) {
    const forged = await post({...body, sampleCoverage: {...publicView.sampleCoverage, prior: 999}})
    assert.equal(forged.status, 400, `sampleCoverage must not be accepted as ${label} input`)
    assert.equal(forged.json.error.code, 'TRIAL_INPUT')
  }
  assert.equal((await observe()).generation, 0, 'forged coverage input must not change trial state')
  assert.deepEqual((await ok(read)).sampleCoverage, publicView.sampleCoverage)
  gate.browser=false
  assert.deepEqual(await ok(read),{ ...publicView, readOnly:true })
  assert.equal((await post(vote(token))).status,403)
  gate.browser=true
  assert(!existsSync(learningFile+'.paper-trial.sqlite'))
  const results=await Promise.all([post(vote(token)),post(vote(token))])
  assert.deepEqual(results.map(x=>x.status).sort(),[200,400])
  assert.equal((await observe()).generation,1)
  const staleRollback=await ok(preview)
  writeFileSync(paperFile,changed)
  assert.equal((await post(vote(staleRollback.token,'revert'))).json.error.code,'TRIAL_CHANGED')
  assert.equal((await ok(preview)).token,undefined)
  writeFileSync(paperFile,original)
  assert.equal((await observe()).generation,1)
  assert.match(await describe(),/变更后暂无新的有效结果/)
  assert.deepEqual(await observe('learning'),baseline)
  const old=(await ok(preview)).token
  await ok({mode:'broker-paper'},'mode')
  await assert.rejects(()=>observe())
  assert.equal((await post(read)).status,409)
  assert.equal((await post(preview)).status,409)
  await ok({mode:'paper'},'mode')
  assert.equal((await post(vote(old,'revert'))).status,400)
  const restartVote=vote((await ok(preview)).token,'revert')
  await close()
  fixtureTime--
  app=await boot(config)
  const backwards=await post(preview)
  assert.equal(backwards.status,409)
  assert.equal(backwards.json.error.code,'TRIAL_CHANGED')
  fixtureTime++
  assert.equal((await post(restartVote)).status,400)
  assert.equal((await observe()).generation,1)
  const late=await ok(preview)
  fixtureTime=late.expiresAt
  assert.equal((await post(vote(late.token,'revert'))).status,409)
  assert.equal((await observe()).generation,1)
  const next=await ok(preview)
  assert.ok(next.canRevert && !next.canApply)
  assert.equal((await ok(vote(next.token,'revert'))).generation,2)
  const restored=await observe()
  assert.equal(restored.canApply,false)
  assert.deepEqual(restored.parameters,publicView.parameters)
  assert.deepEqual(await observe('learning'),baseline)
  assert.deepEqual(JSON.parse(readFileSync(paperFile,'utf8')).orders,JSON.parse(ledger).orders)
  await close()
  const bad = trialLedger().state
  for (let i=0;i<bad.orders.length;i+=2) {
    const buy=bad.orders[i], sell=bad.orders[i+1]
    if (i%4) buy.evidenceSnapshot[0].verified=false
    else {
      sell.avgFillPrice=sell.notional=102
      sell.realizedPnl=0
      bad.cash.HKD+=3
    }
  }
  const rejectedFile = join(home(),'excluded.json'), isolatedModel = join(home(),'excluded-model.json')
  writeFileSync(rejectedFile,JSON.stringify(bad))
  app=await boot({...config,paperFile:rejectedFile,learningFile:isolatedModel})
  const rejected=await observe()
  assert.equal(rejected.excluded,30)
  assert.equal(rejected.samples,0)
  assert.equal(rejected.quality.reasons.unverified,15)
  assert.equal(rejected.quality.reasons.flat,15)
  assert.deepEqual(await ok(preview),rejected)
  assert.equal(rejected.canApply,false)
  assert.equal(rejected.token,undefined)
  const rejectedText=await describe()
  assert.match(rejectedText,/无已核验证据 15，扣费后持平 15/)
  assertCoverage(rejected, covExpected(
    ['2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14','2026-12-21']),
    rejectedText, 'all 30 rounds excluded on 2026-12-21')
  assert.doesNotMatch(JSON.stringify(rejected),/PRIVATE|700.HK|P000|inputDigest/)
  assert(!existsSync(isolatedModel+'.paper-trial.sqlite'))
  assert.deepEqual(JSON.parse(readFileSync(rejectedFile,'utf8')).orders,bad.orders)
  // T4: two read entries × two actions, each in its own fresh trial database.
  // The failure is observed through the entry, then storage is restored BEFORE
  // submitting the original credential — never a new preview to revoke it.
  for (const entry of ['panel','tool']) for (const change of ['apply','revert']) {
    await close()
    const tag=`${entry}-${change}`, cellPaper=join(home(),`t4-paper-${tag}.json`), cellModel=join(home(),`t4-model-${tag}.json`)
    const dbPath=cellModel+'.paper-trial.sqlite'
    const t4Coverage=covExpected(
      ['2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14','2026-12-21'],
      {}, change==='apply' ? [30,21,9,0] : [30,21,9,9])
    writeFileSync(cellPaper,ledger)
    app=await boot({...config,paperFile:cellPaper,learningFile:cellModel})
    if (change==='revert') {
      const seed=await ok(preview)
      assert.equal(seed.canRevert,false)
      assert.equal((await ok(vote(seed.token,'apply'))).generation,1)
    }
    const beforeLearning=await observe('learning')
    const ticket=await ok(preview)
    assert.equal(change==='apply'?ticket.canApply:ticket.canRevert,true,`${tag}: preview must offer ${change}`)
    const saved=existsSync(dbPath)?readFileSync(dbPath):null
    writeFileSync(dbPath,'bad'.repeat(300))
    if (entry==='panel') {
      for (let i=0;i<2;i++) {
        const failed=await post(read)
        assert.equal(failed.status,503,`${tag}: damaged trial storage read ${i+1} must report 503`)
        assert.equal(failed.json.error.code,'TRIAL_UNAVAILABLE')
      }
    } else {
      for (let i=0;i<2;i++) await assert.rejects(()=>app.tools.get('lb_observe').execute({view:'trial',format:'json'},{}),
        err=>/TRIAL_STORAGE/.test(err.message),`${tag}: damaged trial storage tool read ${i+1} must fail`)
    }
    if (saved) writeFileSync(dbPath,saved)
    else rmSync(dbPath)
    for (let i=0;i<2;i++) {
      const stale=await post(vote(ticket.token,change))
      assert.equal(stale.status,400,`${tag}: restoring storage must not revive the old ${change} confirmation (attempt ${i+1})`)
      assert.equal(stale.json.error.code,'TRIAL_CONFIRM',`${tag}: stale ${change} confirmation must be rejected as TRIAL_CONFIRM (attempt ${i+1})`)
    }
    const after=await observe()
    assert.equal(after.generation,change==='apply'?0:1,`${tag}: rejected confirmation must not add a generation`)
    assert.equal(after.token,undefined)
    assertCoverage(after,t4Coverage,undefined,`${tag}: restored read must recompute coverage from the live ledger, not a failed read`)
    assert.deepEqual(await observe('learning'),beforeLearning,`${tag}: learning state must stay unchanged`)
    if (saved) assert.deepEqual(readFileSync(dbPath),saved,`${tag}: existing trial bytes must stay unchanged`)
    else assert.equal(existsSync(dbPath),false,`${tag}: restoring a nonexistent trial database must not create it`)
    assert.deepEqual(JSON.parse(readFileSync(cellPaper,'utf8')).orders,JSON.parse(ledger).orders)
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
    await close()
    app=await boot({...config,paperFile:cellPaper,learningFile:cellModel})
    const reopened=await observe()
    assert.equal(reopened.generation,change==='apply'?0:1,`${tag}: reopening must keep the generation`)
    assert.equal(reopened.token,undefined,`${tag}: reopening must not issue a token`)
    assertCoverage(reopened,t4Coverage,undefined,`${tag}: reopening must expose freshly recomputed coverage without a credential`)
    const afterReopen=await post(vote(ticket.token,change))
    assert.equal(afterReopen.status,400,`${tag}: reopening must not revive the old ${change} confirmation`)
    assert.equal(afterReopen.json.error.code,'TRIAL_CONFIRM',`${tag}: reopened rejection must be TRIAL_CONFIRM`)
    assert.deepEqual(await observe('learning'),beforeLearning,`${tag}: learning state must stay unchanged after reopening`)
    if (saved) assert.deepEqual(readFileSync(dbPath),saved,`${tag}: trial bytes must stay unchanged after reopening`)
    else assert.equal(existsSync(dbPath),false,`${tag}: reopening must not create a nonexistent trial database`)
    assert.deepEqual(JSON.parse(readFileSync(cellPaper,'utf8')).orders,JSON.parse(ledger).orders)
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
  }
  // T5: after an observed failure and restoration, only a fresh preview works.
  // The old credential is invalidated by the failed read alone, never by the
  // new preview. Consistent reads from both entries preserve its replacement.
  for (const change of ['apply','revert']) {
    await close()
    const tag=`t5-${change}`, cellPaper=join(home(),`t5-paper-${tag}.json`), cellModel=join(home(),`t5-model-${tag}.json`)
    const dbPath=cellModel+'.paper-trial.sqlite'
    const t5Mondays=['2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14','2026-12-21']
    const t5Before=covExpected(t5Mondays,{},change==='apply' ? [30,21,9,0] : [30,21,9,9])
    const t5After=covExpected(t5Mondays,{},[30,21,9,9])
    writeFileSync(cellPaper,ledger)
    app=await boot({...config,paperFile:cellPaper,learningFile:cellModel})
    if (change==='revert') {
      const seed=await ok(preview)
      assert.equal(seed.canApply,true)
      assert.equal((await ok(vote(seed.token,'apply'))).generation,1)
    }
    const expectedBefore=change==='apply'?0:1
    const beforeLearning=await observe('learning')
    const beforeModel=(await app.call(route+'snapshot')).json.data.learning
    assert.equal((await observe()).generation,expectedBefore)
    const old=await ok(preview)
    assert.equal(change==='apply'?old.canApply:old.canRevert,true,`${tag}: old preview must offer ${change}`)
    const saved=existsSync(dbPath)?readFileSync(dbPath):null
    writeFileSync(dbPath,'bad'.repeat(300))
    if (change==='apply') {
      const failed=await post(read)
      assert.equal(failed.status,503,`${tag}: observed storage failure must remain 503`)
      assert.equal(failed.json.error.code,'TRIAL_UNAVAILABLE')
    } else {
      await assert.rejects(()=>app.tools.get('lb_observe').execute({view:'trial',format:'json'},{}),
        err=>/TRIAL_STORAGE/.test(err.message),`${tag}: observed tool storage failure must keep its error`)
    }
    if (saved) writeFileSync(dbPath,saved)
    else rmSync(dbPath)
    const fresh=await ok(preview)
    assert.equal(change==='apply'?fresh.canApply:fresh.canRevert,true,`${tag}: re-preview after restoration must offer ${change}`)
    assert.notEqual(fresh.token,old.token)
    assertCoverage(fresh,t5Before,undefined,`${tag}: fresh preview after storage restoration`)
    assert.equal((await observe()).generation,expectedBefore,`${tag}: preview must not write before confirmation`)
    const readData=await ok(read)
    const readTool=await observe()
    for (const view of [readData,readTool]) {
      assert.equal(view.generation,expectedBefore)
      assert.equal(view.token,undefined)
      assert.equal(view.canApply,change==='apply')
      assert.equal(view.canRevert,change==='revert')
      assertCoverage(view,t5Before,undefined,`${tag}: consistent read after storage restoration`)
      assert.doesNotMatch(JSON.stringify(view),/PRIVATE|P000|700\.HK|inputDigest|token/)
      assert.equal(JSON.stringify(view).includes(fresh.token),false)
    }
    gate.browser=false
    assert.equal((await post(preview)).status,403,`${tag}: hidden preview must stay forbidden`)
    assert.equal((await post(vote(fresh.token,change))).status,403,`${tag}: hidden confirmation must stay forbidden`)
    gate.browser=true
    const stale=await post(vote(old.token,change))
    assert.equal(stale.status,400,`${tag}: old credential must stay invalid after restoration and new preview`)
    assert.equal(stale.json.error.code,'TRIAL_CONFIRM')
    assert.equal((await observe()).generation,expectedBefore,`${tag}: rejected old credential must not write`)
    const applied=await ok(vote(fresh.token,change))
    assert.equal(applied.change,change)
    assert.equal(applied.generation,expectedBefore+1,`${tag}: fresh credential must add exactly one generation`)
    const replay=await post(vote(fresh.token,change))
    assert.equal(replay.status,400,`${tag}: replay of the new credential must be rejected`)
    assert.equal(replay.json.error.code,'TRIAL_CONFIRM')
    const committed=await observe()
    assert.equal(committed.generation,expectedBefore+1)
    assertCoverage(committed,t5After,undefined,`${tag}: confirmed action advances coverage with the new generation`)
    assert.deepEqual(await observe('learning'),beforeLearning,`${tag}: trading learning state must be unchanged`)
    assert.deepEqual((await app.call(route+'snapshot')).json.data.learning,beforeModel,`${tag}: trading model view must be unchanged`)
    assert.deepEqual(JSON.parse(readFileSync(cellPaper,'utf8')).orders,JSON.parse(ledger).orders,`${tag}: simulated orders must be unchanged`)
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
    await close()
    app=await boot({...config,paperFile:cellPaper,learningFile:cellModel})
    const reopened=await observe()
    assert.equal(reopened.generation,expectedBefore+1,`${tag}: restart must keep exactly one new generation`)
    assertCoverage(reopened,t5After,undefined,`${tag}: restart keeps the committed coverage`)
    assert.equal(reopened.token,undefined)
    assert.equal((await post(vote(fresh.token,change))).status,400,`${tag}: restart must not revive the consumed credential`)
    assert.equal((await post(vote(old.token,change))).status,400,`${tag}: restart must not revive the invalid old credential`)
    assert.equal((await observe()).generation,expectedBefore+1)
    assert.deepEqual(await observe('learning'),beforeLearning,`${tag}: restart must keep trading learning state`)
    assert.deepEqual((await app.call(route+'snapshot')).json.data.learning,beforeModel,`${tag}: restart must keep trading model view`)
    assert.deepEqual(JSON.parse(readFileSync(cellPaper,'utf8')).orders,JSON.parse(ledger).orders,`${tag}: restart must keep simulated orders`)
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
  }
  // ===== F5: weekly follow-up through the real tool/panel/preview routes, isolated temp home + fake broker =====
  {
    await close()
    const paperFileA=join(home(),'f5-paper.json'),modelFileA=join(home(),'f5-model.json')
    const dbA=modelFileA+'.paper-trial.sqlite'
    const configA={...config,paperFile:paperFileA,learningFile:modelFileA}
    const bootA=async()=>{app=await boot(configA)}
    const rawA=()=>app.tools.get('lb_observe').execute({view:'trial',format:'json'},{})
    const writeA=paper=>writeFileSync(paperFileA,JSON.stringify(paper.state))

    // Stage 1: apply on Sunday 2026-11-29 12:00 Beijing with only the baseline ledger.
    writeA(trialLedger())
    fixtureTime=bjTime('2026-11-29T12:00:00.000')
    await bootA()
    const learningA=await observe('learning')
    const modelViewA=(await app.call(route+'snapshot')).json.data.learning
    const applyPreviewA=await ok(preview)
    assert.equal(applyPreviewA.canApply,true)
    assert.equal(applyPreviewA.canRevert,false)
    assert.ok(applyPreviewA.token && applyPreviewA.expiresAt===fixtureTime+120000)
    const applyTokenA=applyPreviewA.token
    assert.equal(existsSync(dbA),false,'F5: preview alone must not create the trial database')
    const applyPaperA=readFileSync(paperFileA)
    const appliedA=await ok(vote(applyTokenA))
    assert.equal(appliedA.generation,1)
    assert.equal(appliedA.change,'apply')
    assert.equal(existsSync(dbA),true,'F5: the confirmed apply creates the trial database')
    const dbAfterApplyA=readFileSync(dbA)
    const t0=await observe()
    const t0Panel=await ok(read)
    const t0Preview=await ok(preview)
    const {token:t0Token,expiresAt:t0ExpiresAt,...t0Public}=t0Preview
    assert.ok(t0Token && t0ExpiresAt===fixtureTime+120000)
    assert.deepEqual(t0,t0Public,'F5 after apply: tool JSON equals preview public fields')
    assert.deepEqual(t0Panel,{...t0Public,readOnly:false},'F5 after apply: panel read equals preview public fields')
    assert.equal(t0.generation,1)
    assert.deepEqual(t0.parameters,{span:0.42,second:0.6,third:0.4})
    assert.deepEqual(t0.followUp,{n:0,before:null,after:null})
    assert.equal(t0.samples,30)
    assert.deepEqual(t0.followUpWeeks,{
      weeks:f5Weeks(['2026-10-05','2026-10-12','2026-10-19','2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23'],
        ['before','before','before','before','before','before','before','change']),
      prior:0,weeksWithSamples:0,
    },'F5 just applied: eight empty weeks, change week is also current')
    const t0Text=await describe()
    assertCoverage(t0, covExpected(
      ['2026-10-05','2026-10-12','2026-10-19','2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23'],
      {}, [30,21,9,9]), t0Text, 'F5 just applied: baseline rounds are earlier but still reserved holdout')
    assert.deepEqual(readFileSync(dbA),dbAfterApplyA,'F5: ordinary tool/panel/preview reads must not change trial bytes')
    assert.deepEqual(readFileSync(paperFileA),applyPaperA,'F5: a trial must not write the simulated ledger')
    await close()

    // Stage 2: two follow-ups begun after apply, still Sunday 14:00; they are both change-week and current-week rounds.
    writeA(f5Ledger(F5_EARLY))
    fixtureTime=bjTime('2026-11-29T14:00:00.000')
    await bootA()
    const dbT1=readFileSync(dbA),paperT1=readFileSync(paperFileA)
    const t1=await observe()
    const t1Panel=await ok(read)
    const t1Preview=await ok(preview)
    const {token:t1Token,expiresAt:t1ExpiresAt,...t1Public}=t1Preview
    assert.ok(t1Token && t1ExpiresAt===fixtureTime+120000)
    assert.deepEqual(t1,t1Public)
    assert.deepEqual(t1Panel,{...t1Public,readOnly:false})
    assert.equal(t1.generation,1)
    assert.equal(t1.samples,32)
    assert.deepEqual(t1.followUp,{n:2,before:0.860256,after:0.808201})
    assert.deepEqual(t1.followUpWeeks,{
      weeks:f5Weeks(['2026-10-05','2026-10-12','2026-10-19','2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23'],
        ['before','before','before','before','before','before','before','change'],{7:f5Cell(2,F5_LOSS)}),
      prior:0,weeksWithSamples:1,
    })
    const t1Text=await describe()
    assertCoverage(t1, covExpected(
      ['2026-10-05','2026-10-12','2026-10-19','2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23'],
      {7:[2,0,2,0]}, [30,22,8,8]), t1Text, 'F5 change week: new rounds are reserved and not overlapping the training cutoff')
    assert.deepEqual(readFileSync(dbA),dbT1,'F5: change-week reads must not change trial bytes')
    assert.deepEqual(readFileSync(paperFileA),paperT1,'F5: change-week reads must not change the simulated ledger')
    await close()

    // Stage 3: Sunday 2027-01-03, six non-empty decision weeks; overall error improved while two weeks got worse.
    writeA(f5Ledger(F5_CHANGE_WEEK))
    fixtureTime=bjTime('2027-01-03T15:00:00.000')
    await bootA()
    const dbCW=readFileSync(dbA),paperCW=readFileSync(paperFileA)
    const cw=await observe()
    const cwPanel=await ok(read)
    const cwPreview=await ok(preview)
    const {token:cwToken,expiresAt:cwExpiresAt,...cwPublic}=cwPreview
    assert.ok(cwToken && cwExpiresAt===fixtureTime+120000)
    assert.deepEqual(cw,cwPublic,'F5 six-week: tool JSON equals preview public fields')
    assert.deepEqual(cwPanel,{...cwPublic,readOnly:false},'F5 six-week: panel read equals preview public fields')
    assert.equal(cw.generation,1)
    assert.equal(cw.samples,43)
    assert.equal(cw.older,0)
    assert.equal(cw.excluded,0)
    assert.deepEqual(cw.followUp,{n:13,before:0.531410,after:0.501278})
    assert.deepEqual(cw.followUpWeeks,{
      weeks:f5Weeks(['2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14','2026-12-21','2026-12-28'],
        ['before','before','change','after','after','after','after','after'],
        {2:f5Cell(2,F5_LOSS),3:f5Cell(4,F5_LOSS),4:f5Cell(4,F5_WIN),5:f5Cell(1,F5_LOSS),6:f5Cell(1,F5_WIN),7:f5Cell(1,F5_LOSS)}),
      prior:0,weeksWithSamples:6,
    },'F5 six-week: only non-empty weeks carry rounds; empty weeks keep null errors')
    assert.deepEqual(readFileSync(dbA),dbCW,'F5: six-week reads must not write trial storage')
    assert.deepEqual(readFileSync(paperFileA),paperCW,'F5: six-week reads must not write the simulated ledger')
    assert.doesNotMatch(JSON.stringify(cw),/PRIVATE|P000|700\.HK|inputDigest/,'F5: trial JSON must not leak paper evidence or symbols')
    assert.equal(JSON.stringify(cw).includes(cwToken),false,'F5: trial JSON must not leak the operator credential')
    const cwText=await describe()
    assertCoverage(cw, covExpected(
      ['2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14','2026-12-21','2026-12-28'],
      {2:[2,0,2,0],3:[4,0,4,0],4:[4,0,4,0],5:[1,0,1,0],6:[1,0,1,0],7:[1,0,1,0]}, [30,30,0,0]),
      cwText, 'F5 six-week: global split leaves all change-week and later rounds in holdout')
    assert.match(cwText,/^变差周：2026-12-07、2026-12-21。$/m,'F5: Chinese report must point out both worsening weeks by full Monday date')
    assert.deepEqual(weekLines(cwText),[
      '决策周 2026-11-23：2 个回合来自 1 个决策日、1 个标的，预测误差 0.860256 → 0.808201，变好（变更周）。',
      '决策周 2026-11-30：4 个回合来自 1 个决策日、1 个标的，预测误差 0.860256 → 0.808201，变好。',
      '决策周 2026-12-07：4 个回合来自 1 个决策日、1 个标的，预测误差 0.005256 → 0.010201，变差。',
      '决策周 2026-12-14：1 个回合来自 1 个决策日、1 个标的，预测误差 0.860256 → 0.808201，变好。',
      '决策周 2026-12-21：1 个回合来自 1 个决策日、1 个标的，预测误差 0.005256 → 0.010201，变差。',
      '决策周 2026-12-28：1 个回合来自 1 个决策日、1 个标的，预测误差 0.860256 → 0.808201，变好（本周未完）。',
    ],'F5: text lists every non-empty week with Monday date, rounds, decision days, symbols and both errors')
    assert.match(cwText,/^以上 6 个非空周共 13 个回合；另有 0 个更早的变更后回合在这八周之前，仍计入总对照。$/m)
    assert.match(cwText,/^读取所在周为 2026-12-28 至 2027-01-04（北京时间，周一 00:00 至下周一 00:00），截至本次读取尚未结束。$/m)
    assert.match(cwText,/^变更周范围：最近一次变更所在周为 2026-11-23（北京时间周一 00:00 至下周一 00:00）；只有决策严格晚于变更时刻的新回合才计入后续对照。$/m)
    assert.match(cwText,/最近 500 个有效完整回合/)
    assert.match(cwText,/空周不表示没有交易或持续在线/)
    assert.match(cwText,/不等于长期有效或盈利/)
    assert.doesNotMatch(cwText,/PRIVATE|P000|700\.HK|inputDigest/)
    assert.equal(cwText.includes(cwToken),false)
    assert.ok(Buffer.byteLength(cwText,'utf8')<=24000,'F5: weekly text stays within the 24000-byte tool budget')
    assert.match(t0Text,/^变更后暂无新的有效结果。$/m,'F5: no new follow-up says so plainly')
    assert.equal(weekLines(t0Text).length,0)
    assert.doesNotMatch(t0Text,/0\.000000|null/,'F5: empty weeks must not show zero or null errors')
    assert.match(t0Text,/^读取所在周为 2026-11-23 至 2026-11-30（北京时间，周一 00:00 至下周一 00:00），截至本次读取尚未结束。$/m)
    assert.match(t0Text,/^最近八周（2026-10-05 至 2026-11-23，按北京时间周一）内暂无新的有效结果。$/m,'F5 no weekly rows: plain empty sentence without a prior-follow-up claim')
    assert.doesNotMatch(t0Text,/窗口前已有/,'F5 no weekly rows: must not claim earlier follow-ups exist')
    assert.match(t0Text,/^变更周范围：最近一次变更所在周为 2026-11-23（北京时间周一 00:00 至下周一 00:00）/m)
    assert.match(t0Text,/最近 500 个有效完整回合/)
    assert.match(t1Text,/^决策周 2026-11-23：2 个回合来自 1 个决策日、1 个标的，预测误差 0\.860256 → 0\.808201，变好（变更周，本周未完）。$/m)
    assert.match(t1Text,/^这些非空周中没有变差周。$/m)
    assert.match(t1Text,/^以上 1 个非空周共 2 个回合；另有 0 个更早的变更后回合在这八周之前，仍计入总对照。$/m)
    await close()

    // Stage 4: Sunday 2027-01-24, all eight displayed weeks non-empty plus two earlier follow-ups outside the window.
    writeA(f5Ledger(F5_EIGHT_WEEKS))
    fixtureTime=bjTime('2027-01-24T15:00:00.000')
    await bootA()
    const db8=readFileSync(dbA),paper8=readFileSync(paperFileA)
    const raw8=await rawA()
    assert.ok(Buffer.byteLength(raw8,'utf8')<=24000,'F5: eight-week trial JSON stays within the 24000-byte tool budget')
    const eight=JSON.parse(raw8).data
    const eightPanel=await ok(read)
    const eightPreview=await ok(preview)
    const {token:eightToken,expiresAt:eightExpiresAt,...eightPublic}=eightPreview
    assert.ok(eightToken && eightExpiresAt===fixtureTime+120000)
    assert.deepEqual(eight,eightPublic,'F5 eight-week: tool JSON equals preview public fields')
    assert.deepEqual(eightPanel,{...eightPublic,readOnly:false},'F5 eight-week: panel read equals preview public fields')
    assert.equal(eight.generation,1)
    assert.equal(eight.samples,46)
    assert.equal(eight.older,0)
    assert.equal(eight.excluded,0)
    assert.deepEqual(eight.followUp,{n:16,before:0.486194,after:0.459076})
    assert.deepEqual(eight.followUpWeeks,{
      weeks:f5Weeks(['2026-11-30','2026-12-07','2026-12-14','2026-12-21','2026-12-28','2027-01-04','2027-01-11','2027-01-18'],
        Array(8).fill('after'),
        {0:f5Cell(4,F5_LOSS),1:f5Cell(4,F5_WIN),2:f5Cell(1,F5_LOSS),3:f5Cell(1,F5_WIN),4:f5Cell(1,F5_LOSS),5:f5Cell(1,F5_LOSS),6:f5Cell(1,F5_WIN),7:f5Cell(1,F5_WIN)}),
      prior:2,weeksWithSamples:8,
    },'F5 eight-week: all eight weeks are populated; two change-week rounds are earlier than the window')
    assert.deepEqual(readFileSync(dbA),db8,'F5: eight-week tool/panel/preview reads must not change trial bytes')
    assert.deepEqual(readFileSync(paperFileA),paper8,'F5: eight-week reads must not change the simulated ledger')
    assert.doesNotMatch(JSON.stringify(eight),/PRIVATE|P000|700\.HK|inputDigest/)
    assert.equal(JSON.stringify(eight).includes(eightToken),false)
    const eightText=await describe()
    assertCoverage(eight, covExpected(
      ['2026-11-30','2026-12-07','2026-12-14','2026-12-21','2026-12-28','2027-01-04','2027-01-11','2027-01-18'],
      {0:[4,0,4,0],1:[4,0,4,0],2:[1,0,1,0],3:[1,0,1,0],4:[1,0,1,0],5:[1,0,1,0],6:[1,0,1,0],7:[1,0,1,0]}, [32,32,0,0]),
      eightText, 'F5 eight-week: all eight weeks populated, two change-week rounds are earlier than the window')
    assert.ok(Buffer.byteLength(eightText,'utf8')<=24000,'F5: eight-week trial text stays within the 24000-byte tool budget')
    assert.deepEqual(weekLines(eightText),[
      '决策周 2026-11-30：4 个回合来自 1 个决策日、1 个标的，预测误差 0.860256 → 0.808201，变好。',
      '决策周 2026-12-07：4 个回合来自 1 个决策日、1 个标的，预测误差 0.005256 → 0.010201，变差。',
      '决策周 2026-12-14：1 个回合来自 1 个决策日、1 个标的，预测误差 0.860256 → 0.808201，变好。',
      '决策周 2026-12-21：1 个回合来自 1 个决策日、1 个标的，预测误差 0.005256 → 0.010201，变差。',
      '决策周 2026-12-28：1 个回合来自 1 个决策日、1 个标的，预测误差 0.860256 → 0.808201，变好。',
      '决策周 2027-01-04：1 个回合来自 1 个决策日、1 个标的，预测误差 0.860256 → 0.808201，变好。',
      '决策周 2027-01-11：1 个回合来自 1 个决策日、1 个标的，预测误差 0.005256 → 0.010201，变差。',
      '决策周 2027-01-18：1 个回合来自 1 个决策日、1 个标的，预测误差 0.005256 → 0.010201，变差（本周未完）。',
    ])
    assert.match(eightText,/^变差周：2026-12-07、2026-12-21、2027-01-11、2027-01-18。$/m)
    assert.match(eightText,/^以上 8 个非空周共 14 个回合；另有 2 个更早的变更后回合在这八周之前，仍计入总对照。$/m)
    assert.match(eightText,/^读取所在周为 2027-01-18 至 2027-01-25（北京时间，周一 00:00 至下周一 00:00），截至本次读取尚未结束。$/m)
    assert.match(eightText,/^变更周范围：最近一次变更所在周为 2026-11-23（北京时间周一 00:00 至下周一 00:00）/m)
    assert.match(eightText,/最近 500 个有效完整回合/)
    assert.match(eightText,/空周不表示没有交易或持续在线/)
    assert.match(eightText,/不等于长期有效或盈利/)
    assert.doesNotMatch(eightText,/PRIVATE|P000|700\.HK|inputDigest/)
    assert.equal(eightText.includes(eightToken),false)
    assert.equal(eightText.includes('token'),false)

    // Stage 5: revert preview on Sunday 23:59:30, ordinary reads before and across Monday midnight, then the first confirm.
    fixtureTime=bjTime('2027-01-24T23:59:30.000')
    const crossPreview=await ok(preview)
    const {token:crossToken,expiresAt:crossExpiresAt,...crossPublic}=crossPreview
    assert.ok(crossToken && crossExpiresAt===fixtureTime+120000,'F5: the revert preview starts a fresh 120s window')
    assert.equal(crossPublic.canRevert,true)
    assert.deepEqual(crossPublic.followUpWeeks,eightPublic.followUpWeeks,'F5: a new preview does not change the public report')
    const dbCross=readFileSync(dbA),paperCross=readFileSync(paperFileA)
    fixtureTime=bjTime('2027-01-24T23:59:40.000')
    const crossTool=await observe()
    assert.deepEqual(crossTool,crossPublic,'F5: tool read under a pending revert equals the preview public fields')
    assert.equal(JSON.stringify(crossTool).includes(crossToken),false)
    fixtureTime=bjTime('2027-01-24T23:59:50.000')
    const crossPanel=await ok(read)
    assert.deepEqual(crossPanel,{...crossPublic,readOnly:false},'F5: panel read under a pending revert equals the preview public fields')
    assert.deepEqual(readFileSync(dbA),dbCross,'F5: consistent reads under an approval must not rewrite trial bytes')
    assert.deepEqual(readFileSync(paperFileA),paperCross)
    fixtureTime=bjTime('2027-01-25T00:00:00.000')
    const midPanel=await ok(read)
    const {readOnly:midReadOnly,...midPublic}=midPanel
    assert.equal(midReadOnly,false)
    fixtureTime=bjTime('2027-01-25T00:00:05.000')
    const midTool=await observe()
    assert.deepEqual(midTool,midPublic,'F5: across Monday midnight tool JSON and panel read give the same shifted week window')
    const midMondays=['2026-12-07','2026-12-14','2026-12-21','2026-12-28','2027-01-04','2027-01-11','2027-01-18','2027-01-25']
    assert.deepEqual(midTool.followUpWeeks,{
      weeks:f5Weeks(midMondays,Array(8).fill('after'),
        {0:f5Cell(4,F5_WIN),1:f5Cell(1,F5_LOSS),2:f5Cell(1,F5_WIN),3:f5Cell(1,F5_LOSS),4:f5Cell(1,F5_LOSS),5:f5Cell(1,F5_WIN),6:f5Cell(1,F5_WIN)}),
      prior:6,weeksWithSamples:7,
    },'F5: the same stored samples slide; four more become earlier, the new current week stays empty with null errors')
    assert.equal(midTool.generation,1)
    assert.equal(midTool.samples,46)
    assert.deepEqual(midTool.followUp,eight.followUp,'F5: changing the read week does not change the overall follow-up')
    assert.deepEqual(midTool.parameters,eight.parameters)
    assert.equal(JSON.stringify(midTool).includes(crossToken),false)
    assert.deepEqual(readFileSync(dbA),dbCross,'F5: cross-week reads must not write trial bytes')
    const midText=await describe()
    assertCoverage(midTool, covExpected(midMondays,
      {0:[4,0,4,0],1:[1,0,1,0],2:[1,0,1,0],3:[1,0,1,0],4:[1,0,1,0],5:[1,0,1,0],6:[1,0,1,0]}, [36,32,4,0]),
      midText, 'F5 across Monday midnight: the same retained rounds slide from current weeks into prior')
    assert.ok(Buffer.byteLength(midText,'utf8')<=24000)
    assert.equal(weekLines(midText).length,7)
    assert.deepEqual(weekLines(midText).slice(0,3),weekLines(eightText).slice(1,4),'F5: past weeks keep their dates and errors across the week boundary')
    assert.match(midText,/^变差周：2026-12-07、2026-12-21、2027-01-11、2027-01-18。$/m)
    assert.match(midText,/^以上 7 个非空周共 10 个回合；另有 6 个更早的变更后回合在这八周之前，仍计入总对照。$/m)
    assert.match(midText,/^读取所在周为 2027-01-25 至 2027-02-01（北京时间，周一 00:00 至下周一 00:00），截至本次读取尚未结束。$/m)
    assert.doesNotMatch(midText,/0\.000000|null/)
    fixtureTime=bjTime('2027-01-25T00:00:10.000')
    const revertResult=await ok(vote(crossToken,'revert'))
    assert.equal(revertResult.generation,2)
    assert.equal(revertResult.change,'revert')
    const dbReverted=readFileSync(dbA)
    assert.notDeepEqual(dbReverted,dbCross,'F5: the one successful revert persists the new generation')
    const reverted=await observe()
    assert.equal(reverted.generation,2)
    assert.equal(reverted.canRevert,false)
    assert.equal(reverted.canApply,false)
    assert.deepEqual(reverted.parameters,{span:0.45,second:0.6,third:0.4})
    assert.deepEqual(reverted.followUp,{n:0,before:null,after:null})
    assert.equal(reverted.samples,46)
    assert.deepEqual(reverted.followUpWeeks,{
      weeks:f5Weeks(midMondays,['before','before','before','before','before','before','before','change']),
      prior:0,weeksWithSamples:0,
    },'F5 after rollback: only decisions after the rollback count; old follow-ups are not carried over')
    const revertedText=await describe()
    assertCoverage(reverted, covExpected(midMondays,
      {0:[4,0,4,4],1:[1,0,1,1],2:[1,0,1,1],3:[1,0,1,1],4:[1,0,1,1],5:[1,0,1,1],6:[1,0,1,1]}, [36,32,4,4]),
      revertedText, 'F5 after rollback: retained coverage still exists even though post-change follow-up count is zero')
    assert.match(revertedText,/^变更后暂无新的有效结果。$/m)
    assert.equal(weekLines(revertedText).length,0)
    assert.doesNotMatch(revertedText,/0\.000000|null/)
    assert.match(revertedText,/^最近八周（2026-12-07 至 2027-01-25，按北京时间周一）内暂无新的有效结果。$/m,'F5 after rollback: plain empty sentence without a prior-follow-up claim')
    assert.doesNotMatch(revertedText,/窗口前已有/,'F5 after rollback with no weekly rows: must not claim earlier follow-ups exist')
    assert.match(revertedText,/^变更周范围：最近一次变更所在周为 2027-01-25（北京时间周一 00:00 至下周一 00:00）/m)
    assert.equal(revertedText.includes('token'),false)
    const replayCross=await post(vote(crossToken,'revert'))
    assert.equal(replayCross.status,400)
    assert.equal(replayCross.json.error.code,'TRIAL_CONFIRM')
    const replayApply=await post(vote(applyTokenA,'apply'))
    assert.equal(replayApply.status,400)
    assert.equal(replayApply.json.error.code,'TRIAL_CONFIRM')
    assert.equal((await observe()).generation,2,'F5: replays must not add another generation')
    assert.deepEqual(readFileSync(dbA),dbReverted,'F5: rejected replays must not write trial storage')
    assert.deepEqual(readFileSync(paperFileA),paperCross,'F5: revert and replays must not change the simulated ledger')
    assert.deepEqual(await observe('learning'),learningA,'F5: trial rollback must not change trading learning state')
    assert.deepEqual((await app.call(route+'snapshot')).json.data.learning,modelViewA)
    assert.deepEqual(JSON.parse(readFileSync(paperFileA,'utf8')).orders,f5Ledger(F5_EIGHT_WEEKS).state.orders,'F5: simulated orders stay unchanged')
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
    await close()
  }

  // F5 cell B: expiry boundary and permission fences on fresh temp home / fake broker.
  {
    await close()
    const paperFileE=join(home(),'f5e-paper.json'),modelFileE=join(home(),'f5e-model.json')
    const dbE=modelFileE+'.paper-trial.sqlite'
    const configE={...config,paperFile:paperFileE,learningFile:modelFileE}
    const bootE=async()=>{app=await boot(configE)}
    writeFileSync(paperFileE,JSON.stringify(trialLedger().state))
    fixtureTime=bjTime('2026-11-29T12:00:00.000')
    await bootE()
    const applyPreviewE=await ok(preview)
    assert.equal(applyPreviewE.canApply,true)
    const applyResultE=await ok(vote(applyPreviewE.token))
    assert.equal(applyResultE.generation,1)
    await close()
    const eRounds=[{at:'2026-11-30T10:00:00.000'}]
    writeFileSync(paperFileE,JSON.stringify(f5Ledger(eRounds).state))
    fixtureTime=bjTime('2026-11-30T10:05:00.000')
    await bootE()
    const eBase=await observe()
    const ePanel=await ok(read)
    const ePreview=await ok(preview)
    const {token:eToken,expiresAt:eExpiresAt,...ePublic}=ePreview
    assert.deepEqual(eBase,ePublic)
    assert.deepEqual(ePanel,{...ePublic,readOnly:false})
    assert.equal(eBase.generation,1)
    assert.equal(eBase.samples,31)
    assert.deepEqual(eBase.followUp,{n:1,before:0.860256,after:0.808201})
    assert.equal(eBase.followUpWeeks.weeksWithSamples,1)
    assert.equal(eBase.followUpWeeks.prior,0)
    assert.equal(eBase.followUpWeeks.weeks.length,8)
    assert.equal(eBase.followUpWeeks.weeks[0].monday,'2026-10-12')
    assert.equal(eBase.followUpWeeks.weeks[6].monday,'2026-11-23')
    assert.equal(eBase.followUpWeeks.weeks[6].phase,'change')
    assert.deepEqual(eBase.followUpWeeks.weeks[6],{monday:'2026-11-23',current:false,phase:'change',n:0,decisionDays:0,symbols:0,before:null,after:null})
    assert.deepEqual(eBase.followUpWeeks.weeks[7],{monday:'2026-11-30',current:true,phase:'after',n:1,decisionDays:1,symbols:1,...F5_LOSS})
    const eText=await describe()
    assertCoverage(eBase, covExpected(
      ['2026-10-12','2026-10-19','2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30'],
      {7:[1,0,1,0]}, [30,21,9,9]), eText, 'F5 cell B: current-week sample coexists with earlier overlapping holdout')
    assert.match(eText,/^决策周 2026-11-30：1 个回合来自 1 个决策日、1 个标的，预测误差 0\.860256 → 0\.808201，变好（本周未完）。$/m)
    assert.match(eText,/^这些非空周中没有变差周。$/m)
    assert.match(eText,/^变更周范围：最近一次变更所在周为 2026-11-23（北京时间周一 00:00 至下周一 00:00）/m)
    assert.equal(eText.includes(eToken),false)
    assert.equal(weekLines(eText).length,1)
    assert.doesNotMatch(eText,/PRIVATE|P000|700\.HK|inputDigest/)
    const dbEBefore=readFileSync(dbE)
    const paperEBefore=readFileSync(paperFileE)
    // A pending revert preview issued at 10:05:00 expires at 10:07:00.
    fixtureTime=bjTime('2026-11-30T10:05:00.000')
    const exp=await ok(preview)
    assert.ok(exp.token && exp.expiresAt===fixtureTime+120000)
    const {token:expToken,expiresAt:expAt,...expPublic}=exp
    fixtureTime=expAt-1
    const atBefore=await observe()
    assert.equal(atBefore.token,undefined,'F5 expiry: a read before expiry never exposes the credential')
    assert.deepEqual(atBefore,expPublic)
    assert.deepEqual(readFileSync(dbE),dbEBefore,'F5 expiry: a read before expiry is read-only')
    fixtureTime=expAt
    const atExpiry=await observe()
    assert.equal(atExpiry.token,undefined,'F5 expiry: a read at the exact expiry never exposes the credential')
    assert.deepEqual(atExpiry,expPublic)
    assert.deepEqual(readFileSync(dbE),dbEBefore,'F5 expiry: a read at expiry is read-only')
    fixtureTime=expAt-1000
    const staleAfterExpiry=await post(vote(expToken,'revert'))
    assert.equal(staleAfterExpiry.status,400,'F5 expiry: the expired credential is rejected after the expiry read')
    assert.equal(staleAfterExpiry.json.error.code,'TRIAL_CONFIRM')
    assert.equal((await observe()).generation,1)
    assert.deepEqual(readFileSync(dbE),dbEBefore,'F5 expiry: denied expired credential writes nothing')
    // A direct confirm at the exact expiry is a 409 stale window, then the same credential is 400 and never writes.
    fixtureTime=bjTime('2026-11-30T10:05:00.000')
    const exp2=await ok(preview)
    assert.ok(exp2.token && exp2.expiresAt===fixtureTime+120000)
    fixtureTime=exp2.expiresAt
    const directExpiry=await post(vote(exp2.token,'revert'))
    assert.equal(directExpiry.status,409,'F5 expiry: a direct confirm at the exact expiry sees a changed/stale approval')
    assert.equal(directExpiry.json.error.code,'TRIAL_CHANGED')
    fixtureTime=exp2.expiresAt-1
    const retryExpiry=await post(vote(exp2.token,'revert'))
    assert.equal(retryExpiry.status,400)
    assert.equal(retryExpiry.json.error.code,'TRIAL_CONFIRM')
    assert.equal((await observe()).generation,1)
    assert.deepEqual(readFileSync(dbE),dbEBefore,'F5 expiry: failed expiry confirmations write nothing')
    // Permission fences: hidden browser cannot preview/confirm; broker-paper mode rejects tool/report and confirmation.
    fixtureTime=bjTime('2026-11-30T10:05:00.000')
    const denied=await ok(preview)
    assert.ok(denied.token)
    const {token:deniedToken,expiresAt:deniedExpiresAt,...deniedPublic}=denied
    gate.browser=false
    const hiddenRead=await ok(read)
    assert.deepEqual(hiddenRead,{...deniedPublic,readOnly:true},'F5 fence: without the browser operator the panel read is read-only and has no token')
    assert.equal((await post(preview)).status,403)
    assert.equal((await post(vote(deniedToken,'revert'))).status,403)
    gate.browser=true
    await ok({mode:'broker-paper'},'mode')
    await assert.rejects(()=>observe(),/仅支持锁定实盘的本地模拟评分试用/,'F5 fence: broker-paper mode must not expose the paper trial report through the tool')
    assert.equal((await post(read)).status,409)
    assert.equal((await post(preview)).status,409)
    const fenced=await post(vote(deniedToken,'revert'))
    assert.equal(fenced.status,409)
    assert.equal(fenced.json.error.code,'TEAM_PAPER_ONLY')
    assert.deepEqual(readFileSync(dbE),dbEBefore,'F5 fence: denied previews/confirms write nothing')
    await ok({mode:'paper'},'mode')
    const afterMode=await post(vote(deniedToken,'revert'))
    assert.equal(afterMode.status,400,'F5 fence: returning to paper mode must not revive the old credential')
    assert.equal(afterMode.json.error.code,'TRIAL_CONFIRM')
    assert.equal((await observe()).generation,1)
    assert.deepEqual(readFileSync(dbE),dbEBefore,'F5 fence: mode round-trip and rejections write nothing')
    assert.deepEqual(readFileSync(paperFileE),paperEBefore,'F5 fence: simulated ledger bytes stay unchanged')
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
    await close()
  }

  // F5 cell C: only earlier follow-ups exist, none falls in the displayed eight weeks.
  {
    await close()
    const paperFileP=join(home(),'f5p-paper.json'),modelFileP=join(home(),'f5p-model.json')
    const dbP=modelFileP+'.paper-trial.sqlite'
    const configP={...config,paperFile:paperFileP,learningFile:modelFileP}
    const bootP=async()=>{app=await boot(configP)}
    writeFileSync(paperFileP,JSON.stringify(trialLedger().state))
    fixtureTime=bjTime('2026-11-29T12:00:00.000')
    await bootP()
    const applyPreviewP=await ok(preview)
    assert.equal(applyPreviewP.canApply,true)
    assert.equal((await ok(vote(applyPreviewP.token))).generation,1)
    await close()
    writeFileSync(paperFileP,JSON.stringify(f5Ledger(F5_EARLY).state))
    fixtureTime=bjTime('2027-01-24T15:00:00.000')
    await bootP()
    const dbPBefore=readFileSync(dbP),paperPBefore=readFileSync(paperFileP)
    const earlier=await observe()
    const earlierPanel=await ok(read)
    const earlierPreview=await ok(preview)
    const {token:earlierToken,expiresAt:earlierExpiresAt,...earlierPublic}=earlierPreview
    assert.ok(earlierToken && earlierExpiresAt===fixtureTime+120000)
    assert.deepEqual(earlier,earlierPublic)
    assert.deepEqual(earlierPanel,{...earlierPublic,readOnly:false})
    assert.equal(earlier.generation,1)
    assert.equal(earlier.samples,32)
    assert.deepEqual(earlier.followUp,{n:2,before:0.860256,after:0.808201})
    assert.deepEqual(earlier.followUpWeeks,{
      weeks:f5Weeks(['2026-11-30','2026-12-07','2026-12-14','2026-12-21','2026-12-28','2027-01-04','2027-01-11','2027-01-18'],Array(8).fill('after')),
      prior:2,weeksWithSamples:0,
    },'F5 only earlier: overall follow-ups exist, but all eight displayed weeks are empty and two are earlier')
    const earlierText=await describe()
    assertCoverage(earlier, covExpected(
      ['2026-11-30','2026-12-07','2026-12-14','2026-12-21','2026-12-28','2027-01-04','2027-01-11','2027-01-18'],
      {}, [32,22,10,8]), earlierText, 'F5 only earlier: empty displayed weeks still retain prior training and holdout buckets')
    assert.deepEqual(readFileSync(dbP),dbPBefore,'F5 only earlier: reads must not write trial storage')
    assert.deepEqual(readFileSync(paperFileP),paperPBefore,'F5 only earlier: reads must not write the simulated ledger')
    assert.equal(weekLines(earlierText).length,0,'F5 only earlier: no empty week may be listed as a row')
    assert.match(earlierText,/^最近八周（2026-11-30 至 2027-01-18，按北京时间周一）内暂无新的有效结果；窗口前已有 2 个更早的变更后回合，仍计入上面的总对照。$/m)
    assert.match(earlierText,/^变更后新开始并结束 2 个回合，预测误差（变更前 → 变更后）0\.860256 → 0\.808201。$/m)
    assert.doesNotMatch(earlierText,/0\.000000|null/,'F5 only earlier: empty weeks must not show zero/null errors')
    assert.doesNotMatch(earlierText,/以上 \d+ 个非空周/)
    assert.match(earlierText,/^读取所在周为 2027-01-18 至 2027-01-25（北京时间，周一 00:00 至下周一 00:00），截至本次读取尚未结束。$/m)
    assert.match(earlierText,/^变更周范围：最近一次变更所在周为 2026-11-23（北京时间周一 00:00 至下周一 00:00）/m)
    assert.match(earlierText,/最近 500 个有效完整回合/)
    assert.match(earlierText,/空周不表示没有交易或持续在线/)
    assert.match(earlierText,/不等于长期有效或盈利/)
    assert.doesNotMatch(earlierText,/PRIVATE|P000|700\.HK|inputDigest/)
    assert.equal(earlierText.includes(earlierToken),false)
    assert.equal(JSON.stringify(earlier).includes(earlierToken),false)
    assert.ok(Buffer.byteLength(earlierText,'utf8')<=24000)
    await close()
  }

  // F5 cell D: a past week is recomputed when a cross-week sell settles, and a tied week stays neutral.
  {
    await close()
    const paperFileT=join(home(),'f5t-paper.json'),modelFileT=join(home(),'f5t-model.json')
    const dbT=modelFileT+'.paper-trial.sqlite'
    const configT={...config,paperFile:paperFileT,learningFile:modelFileT}
    const bootT=async()=>{app=await boot(configT)}
    const tMondays=['2026-10-19','2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07']
    const tPhases=['before','before','before','before','before','change','after','after']
    writeFileSync(paperFileT,JSON.stringify(trialLedger().state))
    fixtureTime=bjTime('2026-11-29T12:00:00.000')
    await bootT()
    const tPreview=await ok(preview)
    assert.equal(tPreview.canApply,true)
    const tApply=await ok(vote(tPreview.token))
    assert.equal(tApply.generation,1)
    assert.equal(tApply.change,'apply')
    await close()
    // One completed win in the past week, plus a second decision in that same week still held open at the first Monday read.
    const paper=f5Ledger([{at:'2026-12-01T10:00:00.000', win:true}])
    addPair(paper,32,bjTime('2026-12-04T10:00:00.000'))
    const [openBuy,unusedSell]=paper.state.orders.slice(-2)
    assert.equal(openBuy.side,'Buy')
    assert.equal(unusedSell.side,'Sell')
    paper.state.orders.pop()
    paper.state.cash.HKD-=98
    paper.state.positions['700.HK']={symbol:'700.HK',currency:'HKD',book:'paper',quantity:1,
      openedAt:openBuy.filledAt,tierQty:{none:1}}
    writeFileSync(paperFileT,JSON.stringify(paper.state))
    fixtureTime=bjTime('2026-12-07T10:00:00.000')
    await bootT()
    const tFirst=await observe()
    const tFirstText=await describe()
    assert.equal(tFirst.generation,1)
    assert.equal(tFirst.samples,31)
    assert.deepEqual(tFirst.followUp,{n:1,before:F5_WIN.before,after:F5_WIN.after})
    assert.deepEqual(tFirst.followUpWeeks,{
      weeks:f5Weeks(tMondays,tPhases,{6:f5Cell(1,F5_WIN)}),
      prior:0,weeksWithSamples:1,
    },'F5 cross-week first read: the open decision is unfinished and the past week shows one closed round')
    assert.deepEqual(tFirst.followUpWeeks.weeks[7],{monday:'2026-12-07',current:true,phase:'after',n:0,decisionDays:0,symbols:0,before:null,after:null})
    assertCoverage(tFirst, covExpected(tMondays,{6:[1,0,1,0]},[30,21,9,9]),
      tFirstText, 'F5 cross-week first read: open decision is outside coverage; one closed reserved round is in the prior week')
    assert.match(tFirstText,/^决策周 2026-11-30：1 个回合来自 1 个决策日、1 个标的，预测误差 0\.005256 → 0\.010201，变差。$/m)
    assert.match(tFirstText,/^变差周：2026-11-30。$/m)
    assert.match(tFirstText,/^以上 1 个非空周共 1 个回合；另有 0 个更早的变更后回合在这八周之前，仍计入总对照。$/m)
    assert.match(tFirstText,/^读取所在周为 2026-12-07 至 2026-12-14（北京时间，周一 00:00 至下周一 00:00），截至本次读取尚未结束。$/m)
    assert.equal(weekLines(tFirstText).length,1)
    // The held buy from the week of 2026-11-30 sells just after Monday 00:00; the sale is in the new week but the decision belongs to 2026-11-30.
    const crossClose='2026-12-07T10:00:30.000'
    paper.state.orders.push({
      id:`P${String(++paper.state.seq).padStart(6,'0')}`,symbol:'700.HK',currency:'HKD',mode:'paper',book:'paper',status:'Filled',
      createdAt:new Date(bjTime(crossClose)).toISOString(),filledAt:new Date(bjTime(crossClose)).toISOString(),side:'Sell',
      quantity:1,filledQuantity:1,avgFillPrice:99,fees:{total:1},notional:99,claimedConfidence:0.95,
      evidenceSnapshot:openBuy.evidenceSnapshot,realizedPnl:-3,note:'F5 cross-week close',
    })
    delete paper.state.positions['700.HK']
    paper.state.cash.HKD+=98
    await close()
    writeFileSync(paperFileT,JSON.stringify(paper.state))
    fixtureTime=bjTime('2026-12-07T10:00:40.000')
    await bootT()
    const tSecond=await observe()
    const tSecondText=await describe()
    const tSecondRow={monday:'2026-11-30',current:false,phase:'after',n:2,decisionDays:2,symbols:1,before:0.432756,after:0.409201}
    assert.equal(tSecond.samples,32)
    assert.deepEqual(tSecond.followUp,{n:2,before:0.432756,after:0.409201})
    assert.deepEqual(tSecond.followUpWeeks,{
      weeks:f5Weeks(tMondays,tPhases,{6:tSecondRow}),
      prior:0,weeksWithSamples:1,
    },'F5 cross-week sale: the already-shown past week is recomputed from two rounds, not frozen')
    assert.deepEqual(tSecond.followUpWeeks.weeks[7],{monday:'2026-12-07',current:true,phase:'after',n:0,decisionDays:0,symbols:0,before:null,after:null},
      'F5 cross-week sale: selling in the new week does not create a new-week round; it belongs to the decision week')
    assertCoverage(tSecond, covExpected(tMondays,{6:[2,0,2,0]},[30,22,8,8]),
      tSecondText, 'F5 cross-week sale: the newly closed decision joins its decision week and shifts the global split')
    assert.notDeepEqual(tSecond.followUpWeeks.weeks[6],tFirst.followUpWeeks.weeks[6],
      'F5 cross-week sale: the past week changes after a decision from that week settles in a later week')
    assert.match(tSecondText,/^决策周 2026-11-30：2 个回合来自 2 个决策日、1 个标的，预测误差 0\.432756 → 0\.409201，变好。$/m)
    assert.match(tSecondText,/^这些非空周中没有变差周。$/m)
    assert.equal(weekLines(tSecondText).length,1)
    assert.doesNotMatch(tSecondText,/决策周 2026-12-07/)
    assert.match(tSecondText,/跨周卖清会补记到决策周/,'F5 cross-week sale: the text must explain that a later sale is attributed to its decision week')
    assert.doesNotMatch(tSecondText,/定格/,'F5 cross-week sale: past-week numbers must not be described as frozen')
    // A later decision with 0.5 claimed confidence has error 0.25 before and after: a tie, not a worsening week.
    await close()
    addPair(paper,33,bjTime('2026-12-14T10:00:00.000'))
    const [tieBuy,tieSell]=paper.state.orders.slice(-2)
    assert.equal(tieBuy.side,'Buy')
    assert.equal(tieSell.side,'Sell')
    tieBuy.claimedConfidence=0.5
    writeFileSync(paperFileT,JSON.stringify(paper.state))
    fixtureTime=bjTime('2026-12-14T10:00:05.000')
    await bootT()
    const dbTBeforeTie=readFileSync(dbT)
    const tTiePreview=await ok(preview)
    const {token:tTieToken,expiresAt:tTieExpiresAt,...tTiePublic}=tTiePreview
    const tTie=await observe()
    assert.deepEqual(tTie,tTiePublic)
    const tTiePanel=await ok(read)
    assert.deepEqual(tTiePanel,{...tTiePublic,readOnly:false})
    const tTieText=await describe()
    const tTieMondays=['2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14']
    const tTiePhases=['before','before','before','before','change','after','after','after']
    assertCoverage(tTie, covExpected(tTieMondays,{5:[2,0,2,0],7:[1,0,1,0]},[30,23,7,7]),
      tTieText, 'F5 tie week: coverage follows decision weeks and the same global buckets')
    assert.equal(tTie.generation,1)
    assert.equal(tTie.samples,33)
    assert.deepEqual(tTie.followUp,{n:3,before:0.371838,after:0.356134})
    assert.deepEqual(tTie.followUpWeeks,{
      weeks:f5Weeks(tTieMondays,tTiePhases,{
        5:tSecondRow,
        7:{n:1,decisionDays:1,symbols:1,before:0.25,after:0.25},
      }),
      prior:0,weeksWithSamples:2,
    },'F5 tie week: 0.5 claimed confidence yields the same 0.25 error under both models, with the earlier improving week intact')
    assert.deepEqual(tTie.followUpWeeks.weeks[7],{monday:'2026-12-14',current:true,phase:'after',n:1,decisionDays:1,symbols:1,before:0.25,after:0.25})
    assert.deepEqual(weekLines(tTieText),[
      '决策周 2026-11-30：2 个回合来自 2 个决策日、1 个标的，预测误差 0.432756 → 0.409201，变好。',
      '决策周 2026-12-14：1 个回合来自 1 个决策日、1 个标的，预测误差 0.250000 → 0.250000，持平（本周未完）。',
    ],'F5 tie week: text shows 持平 with six decimals and does not call it better or worse')
    assert.match(tTieText,/^这些非空周中没有变差周。$/m,'F5 tie week: a tied week is not listed as a worsening week')
    assert.doesNotMatch(tTieText,/变差周：/)
    assert.match(tTieText,/^变更后新开始并结束 3 个回合，预测误差（变更前 → 变更后）0\.371838 → 0\.356134。$/m)
    assert.match(tTieText,/^以上 2 个非空周共 3 个回合；另有 0 个更早的变更后回合在这八周之前，仍计入总对照。$/m)
    assert.match(tTieText,/^读取所在周为 2026-12-14 至 2026-12-21（北京时间，周一 00:00 至下周一 00:00），截至本次读取尚未结束。$/m)
    assert.match(tTieText,/^变更周范围：最近一次变更所在周为 2026-11-23（北京时间周一 00:00 至下周一 00:00）/m)
    assert.doesNotMatch(tTieText,/PRIVATE|P000|700\.HK|inputDigest/)
    assert.equal(tTieText.includes(tTieToken),false)
    assert.equal(JSON.stringify(tTie).includes(tTieToken),false)
    assert.ok(Buffer.byteLength(tTieText,'utf8')<=24000,'F5 tie week: text stays within the 24000-byte tool budget')
    assert.deepEqual(readFileSync(dbT),dbTBeforeTie,'F5 tie week: preview, read, JSON and text must not write trial storage')
    await close()
  }
  // S5: both fixtures start from generation 1 applied to the 30-round seed,
  // then reload S1 (rollback) or S2 (trial). The HTTP layer rejects a direct
  // on-disk order swap as unreplayable; a fresh restart replays the swapped
  // valid ledger and must expose the same public report. The unchanged ledger
  // remains a positive 200 then 400 control. Same-instance raw-order equality
  // is covered by the unit trial suite.
  for (const change of ['apply','revert']) {
    await close()
    const tag = `s5-${change}`, cellPaper = join(home(),`s5-paper-${tag}.json`), cellModel = join(home(),`s5-model-${tag}.json`)
    const dbPath = cellModel + '.paper-trial.sqlite'
    const s5Coverage = covExpected(
      ['2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14'],
      {6:[500,350,150,0]}, [0,0,0,0])
    fixtureTime = bjTime('2026-11-29T12:00:00.000')
    writeFileSync(cellPaper, JSON.stringify(trialLedger().state))
    app = await boot({...config, paperFile:cellPaper, learningFile:cellModel})
    const seed = await ok(preview)
    assert.equal(seed.generation,0,`${tag}: seed is generation 0`)
    assert.equal(seed.canApply,true,`${tag}: seed offers a trial`)
    assert.equal((await ok(vote(seed.token,'apply'))).generation,1,`${tag}: seed apply commits generation 1`)
    await close()
    fixtureTime = bjTime('2026-12-17T15:00:00.000')
    writeFileSync(cellPaper, JSON.stringify(s5Ledger({swapWins:change==='apply'}).state))
    app = await boot({...config, paperFile:cellPaper, learningFile:cellModel})
    const generation = 1
    const beforeLearning = await observe('learning')
    const originalRaw = readFileSync(cellPaper,'utf8')
    const original = JSON.parse(originalRaw)
    assert.equal(original.orders[61].side,'Sell')
    assert.equal(original.orders[63].side,'Sell')
    assert.equal(original.orders[61].filledAt,original.orders[63].filledAt,`${tag}: fixture sells tie`)
    const originalIds = original.orders.map(order => order.id)
    const swapped = JSON.parse(originalRaw)
    ;[swapped.orders[61],swapped.orders[63]] = [swapped.orders[63],swapped.orders[61]]
    assert.notDeepEqual(swapped.orders.map(order => order.id),originalIds,`${tag}: fixture changes raw sell order`)
    const first = await ok(preview)
    assert.equal(first.generation,generation,`${tag}: preview is on the expected generation`)
    assert.equal(first.code,change==='apply' ? 'READY' : 'NO_IMPROVEMENT',`${tag}: S2 is ready and S1 is not an improvement`)
    assert.equal(change === 'apply' ? first.canApply : first.canRevert,true,`${tag}: preview must offer ${change}`)
    assert.equal(typeof first.token,'string',`${tag}: preview issues an approval credential`)
    assertCoverage(first,s5Coverage,undefined,`${tag}: first preview derives coverage from the same retained samples`)
    const { token, expiresAt, ...publicView } = first
    assert.ok(token && expiresAt,`${tag}: preview carries credential metadata`)
    const saved = existsSync(dbPath) ? readFileSync(dbPath) : null
    assert.ok(saved,`${tag}: the seeded generation 1 is persisted`)
    writeFileSync(cellPaper,JSON.stringify(swapped))
    const panel = await ok(read)
    assert.equal(panel.code,'LEDGER',`${tag}: direct disk swap is refused as unreplayable in the panel`)
    assert.equal(panel.readOnly,false,`${tag}: the panel call is an operator read`)
    assert.equal(panel.samples,null,`${tag}: unreplayable disk swap reports no samples`)
    assert.equal(panel.canApply,false,`${tag}: unreplayable disk swap cannot apply`)
    assert.equal(panel.canRevert,false,`${tag}: unreplayable disk swap cannot revert`)
    assert.equal('token' in panel,false,`${tag}: panel report includes no credential`)
    assert.equal('candidate' in panel || 'validation' in panel || 'followUp' in panel || 'followUpWeeks' in panel,false,
      `${tag}: unreplayable disk swap returns no assessment or weekly report`)
    const { readOnly: panelReadOnly, ...panelPublic } = panel
    assert.equal(panelReadOnly,false)
    assert.deepEqual(await observe(),panelPublic,`${tag}: the tool has the same public disk-drift fields as the panel without readOnly`)
    assert.doesNotMatch(JSON.stringify(panel),/PRIVATE|P000|700\.HK|"token"|"expiresAt"/,`${tag}: disk-drift report leaks no private identifiers or credential`)
    assert.deepEqual(readFileSync(dbPath),saved,`${tag}: consistent read after swap does not write trial bytes`)
    writeFileSync(cellPaper,originalRaw)
    const stale = await post(vote(token,change))
    assert.equal(stale.status,400,`${tag}: restoring the raw order must not revive the invalidated ${change} confirmation`)
    assert.equal(stale.json.error.code,'TRIAL_CONFIRM')
    assert.equal((await observe()).generation,generation,`${tag}: invalidated confirmation does not advance generation`)
    assert.deepEqual(readFileSync(dbPath),saved,`${tag}: invalidated confirmation leaves trial bytes unchanged`)
    const second = await ok(preview)
    assert.equal(second.generation,generation,`${tag}: a fresh preview is still available after restoration`)
    assert.equal(typeof second.token,'string',`${tag}: a fresh preview issues a new credential`)
    assert.equal(second.code,first.code,`${tag}: restored ledger reproduces the original conclusion`)
    assertCoverage(second,s5Coverage,undefined,`${tag}: restored ledger reproduces the same coverage`)
    const fresh = vote(second.token,change)
    writeFileSync(cellPaper,JSON.stringify(swapped))
    const direct = await post(fresh)
    assert.equal(direct.status,409,`${tag}: changed raw order discovered only at submit must be TRIAL_CHANGED`)
    assert.equal(direct.json.error.code,'TRIAL_CHANGED')
    assert.deepEqual(readFileSync(dbPath),saved,`${tag}: changed first submit leaves trial bytes unchanged`)
    writeFileSync(cellPaper,originalRaw)
    const replay = await post(fresh)
    assert.equal(replay.status,400,`${tag}: restoring raw order must not revive the consumed ${change} confirmation`)
    assert.equal(replay.json.error.code,'TRIAL_CONFIRM')
    assert.equal((await observe()).generation,generation,`${tag}: refused direct submit and replay do not advance generation`)
    assert.equal((await observe()).token,undefined,`${tag}: report does not expose a credential`)
    assert.deepEqual(await observe('learning'),beforeLearning,`${tag}: raw order changes and refused votes do not change trading learning state`)
    assert.equal(readFileSync(cellPaper,'utf8'),originalRaw,`${tag}: simulated ledger bytes are restored and unchanged`)
    assert.deepEqual(readFileSync(dbPath),saved,`${tag}: refused votes leave existing trial bytes unchanged`)
    assert.equal(fake.state.submitted.length + fake.state.cancelled.length,0,`${tag}: no real or fake order write`)
    // A fresh process replays the reordered valid ledger; the public report is
    // the same and the ordinary/tool views differ only by the panel readOnly flag.
    writeFileSync(cellPaper,JSON.stringify(swapped))
    await close()
    app = await boot({...config, paperFile:cellPaper, learningFile:cellModel})
    const reorderedPanel = await ok(read)
    assert.deepEqual(reorderedPanel,{...publicView,readOnly:false},`${tag}: restart on reordered raw ledger keeps the same panel report`)
    assertCoverage(reorderedPanel,s5Coverage,undefined,`${tag}: reordered restart panel recomputes the same coverage`)
    assert.equal('token' in reorderedPanel,false,`${tag}: ordinary reordered panel read leaks no credential`)
    const reorderedTool = await observe()
    assert.deepEqual(reorderedTool,publicView,`${tag}: restart on reordered raw ledger keeps the same tool report`)
    assertCoverage(reorderedTool,s5Coverage,undefined,`${tag}: reordered restart tool recomputes the same coverage`)
    const restarted = await ok(preview)
    const { token: restartToken, expiresAt: restartExpiresAt, ...restartPublic } = restarted
    assert.ok(restartToken && restartExpiresAt,`${tag}: reordered restart can still preview its action`)
    assert.deepEqual(restartPublic,publicView,`${tag}: reordered restart preview has the same public fields`)
    assertCoverage(restarted,s5Coverage,undefined,`${tag}: reordered restart preview retains the same coverage`)
    assert.equal(restartPublic.generation,generation)
    assert.deepEqual(await observe('learning'),beforeLearning,`${tag}: reordered restart does not change trading learning state`)
    // Positive control on the unchanged original ledger: one confirmation is
    // accepted (200), then the exact replay is rejected (400) with no further write.
    await close()
    writeFileSync(cellPaper,originalRaw)
    app = await boot({...config, paperFile:cellPaper, learningFile:cellModel})
    assert.deepEqual(await observe('learning'),beforeLearning,`${tag}: unchanged restart keeps trading learning state`)
    const control = await ok(preview)
    assert.equal(control.generation,generation,`${tag}: unchanged control is still generation 1`)
    assert.equal(control.code,first.code,`${tag}: unchanged control keeps the original conclusion`)
    assertCoverage(control,s5Coverage,undefined,`${tag}: unchanged control preview keeps the same coverage`)
    const controlVote = vote(control.token,change)
    const accepted = await post(controlVote)
    assert.equal(accepted.status,200,`${tag}: unchanged original ledger accepts the ${change} once`)
    assert.equal(accepted.json.data.generation,2,`${tag}: accepted control advances to generation 2`)
    assert.equal(accepted.json.data.change,change,`${tag}: accepted control records the requested action`)
    const afterAcceptDb = readFileSync(dbPath)
    const controlReplay = await post(controlVote)
    assert.equal(controlReplay.status,400,`${tag}: replay of the accepted unchanged control is rejected`)
    assert.equal(controlReplay.json.error.code,'TRIAL_CONFIRM')
    assert.equal((await observe()).generation,2,`${tag}: replay does not add another generation`)
    assert.equal((await observe()).token,undefined,`${tag}: ordinary read after control exposes no token`)
    assert.deepEqual(readFileSync(dbPath),afterAcceptDb,`${tag}: rejected control replay leaves trial bytes unchanged`)
    assert.deepEqual(JSON.parse(readFileSync(cellPaper,'utf8')).orders,original.orders,`${tag}: positive control does not reorder paper fills`)
    assert.deepEqual(await observe('learning'),beforeLearning,`${tag}: positive control changes only trial scoring state, not trading learning state`)
    assert.equal(fake.state.submitted.length + fake.state.cancelled.length,0,`${tag}: positive control performs no broker order write`)
    await close()
  }

  // V6: a Sunday preview followed by a Monday read keeps the original
  // authorization across the week boundary. Just inside the 120s window both
  // operations commit once; at the exact expiry the original credential is a
  // 409 stale approval, and its same-time replay is 400 with no second write.
  for (const change of ['apply','revert']) for (const boundary of ['before','expired']) {
    await close()
    const tag=`v6-${change}-${boundary}`
    const cellPaper=join(home(),`v6-paper-${tag}.json`), cellModel=join(home(),`v6-model-${tag}.json`)
    const dbPath=cellModel+'.paper-trial.sqlite'
    writeFileSync(cellPaper,JSON.stringify(trialLedger().state))
    fixtureTime=bjTime('2026-12-20T12:00:00.000')
    app=await boot({...config,paperFile:cellPaper,learningFile:cellModel})
    let generation=0
    if (change==='revert') {
      const seed=await ok(preview)
      assert.equal(seed.canApply,true,`${tag}: fixture offers the initial apply`)
      assert.equal((await ok(vote(seed.token,'apply'))).generation,1,`${tag}: fixture commits generation 1 before revert`)
      generation=1
    }
    fixtureTime=bjTime('2026-12-20T23:59:30.000')
    const beforeLearning=await observe('learning')
    const beforeDb=existsSync(dbPath)?readFileSync(dbPath):null
    const beforePaper=readFileSync(cellPaper)
    const view=await ok(preview)
    assert.equal(view.generation,generation,`${tag}: preview starts on the expected generation`)
    assert.equal(change==='apply'?view.canApply:view.canRevert,true,`${tag}: Sunday preview offers ${change}`)
    const {token,expiresAt}=view
    assert.ok(token && expiresAt===fixtureTime+120000,`${tag}: preview starts a fresh 120s window`)
    assert.deepEqual(existsSync(dbPath)?readFileSync(dbPath):null,beforeDb,`${tag}: preview leaves trial storage unchanged`)
    // Monday 00:00:00 is 30s after the Sunday preview and moves the week window.
    fixtureTime=bjTime('2026-12-21T00:00:00.000')
    const weekRead=await ok(read)
    assert.equal(weekRead.generation,generation,`${tag}: cross-week read keeps the generation`)
    assert.equal('token' in weekRead,false,`${tag}: cross-week read exposes no credential`)
    assert.equal(weekRead.sampleCoverage.weeks[7].monday,'2026-12-21',`${tag}: cross-week read slides the current week to Monday`)
    assert.deepEqual(existsSync(dbPath)?readFileSync(dbPath):null,beforeDb,`${tag}: cross-week read leaves trial storage unchanged`)
    assert.deepEqual(readFileSync(cellPaper),beforePaper,`${tag}: cross-week read leaves the simulated ledger unchanged`)
    fixtureTime=boundary==='before'?expiresAt-1:expiresAt
    if (boundary==='before') {
      const edge=await observe()
      assert.equal(edge.generation,generation,`${tag}: 119999ms read keeps the generation`)
      assert.equal('token' in edge,false,`${tag}: 119999ms read exposes no credential`)
    }
    const submitted=await post(vote(token,change))
    if (boundary==='before') {
      assert.equal(submitted.status,200,`${tag}: 119999ms after preview the ${change} commits`)
      assert.equal(submitted.json.data.generation,generation+1,`${tag}: 119999ms commit advances exactly one generation`)
      assert.equal(submitted.json.data.change,change,`${tag}: 119999ms commit records ${change}`)
      assert.ok(existsSync(dbPath),`${tag}: 119999ms commit persists trial storage`)
      const afterDb=readFileSync(dbPath)
      if(beforeDb) assert.notDeepEqual(afterDb,beforeDb,`${tag}: 119999ms commit changes trial storage`)
      const replay=await post(vote(token,change))
      assert.equal(replay.status,400,`${tag}: replay of the 119999ms commit is rejected`)
      assert.equal(replay.json.error.code,'TRIAL_CONFIRM',`${tag}: replay of the 119999ms commit is TRIAL_CONFIRM`)
      const after=await observe()
      assert.equal(after.generation,generation+1,`${tag}: replay does not add a generation`)
      assert.equal('token' in after,false,`${tag}: ordinary read after commit exposes no credential`)
      assert.deepEqual(readFileSync(dbPath),afterDb,`${tag}: replay leaves committed trial storage unchanged`)
      assert.deepEqual(readFileSync(cellPaper),beforePaper,`${tag}: commit and replay leave simulated orders unchanged`)
    } else {
      assert.equal(submitted.status,409,`${tag}: direct confirm at 120000ms sees a stale window`)
      assert.equal(submitted.json.error.code,'TRIAL_CHANGED',`${tag}: 120000ms submission is TRIAL_CHANGED`)
      const beforeReplay=existsSync(dbPath)?readFileSync(dbPath):null
      assert.deepEqual(beforeReplay,beforeDb,`${tag}: expired submit leaves trial storage unchanged`)
      const replay=await post(vote(token,change))
      assert.equal(replay.status,400,`${tag}: replay of the expired credential is rejected`)
      assert.equal(replay.json.error.code,'TRIAL_CONFIRM',`${tag}: expired replay is TRIAL_CONFIRM`)
      const after=await observe()
      assert.equal(after.generation,generation,`${tag}: expired submit and replay add no generation`)
      assert.equal('token' in after,false,`${tag}: read after expiry exposes no credential`)
      assert.deepEqual(existsSync(dbPath)?readFileSync(dbPath):null,beforeDb,`${tag}: expired submit and replay leave trial storage unchanged`)
      assert.deepEqual(readFileSync(cellPaper),beforePaper,`${tag}: expired submit and replay leave simulated orders unchanged`)
    }
    assert.deepEqual(await observe('learning'),beforeLearning,`${tag}: trial outcome leaves trading learning state unchanged`)
    assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0,`${tag}: no broker order write`)
    await close()
  }

  // V5: paper mode without the locked paperOnly restriction cannot expose the
  // trial through the tool, HTTP read/preview/confirm or panel snapshot.
  {
    await close()
    const unlockedPaper=join(home(),'v5-unlocked-paper.json'), unlockedModel=join(home(),'v5-unlocked-model.json')
    writeFileSync(unlockedPaper,ledger)
    fixtureTime=bjTime('2026-12-18T12:00:00.000')
    app=await boot({...config,paperOnly:false,paperFile:unlockedPaper,learningFile:unlockedModel})
    await assert.rejects(()=>observe(),/仅支持锁定实盘的本地模拟评分试用/,'paperOnly:false: trial tool must reject observation')
    for (const [label,body,code] of [['read',read,'TRIAL_SCOPE'],['preview',preview,'TEAM_PAPER_ONLY'],['confirm',vote('unused'),'TEAM_PAPER_ONLY']]) {
      const refused=await post(body)
      assert.equal(refused.status,409,`paperOnly:false: ${label} must be rejected`)
      assert.equal(refused.json.error.code,code,`paperOnly:false: ${label} is ${code}`)
    }
    const unlockedSnapshot=(await app.call(route+'snapshot')).json.data
    assert.equal(unlockedSnapshot.paperTrialAvailable,false,'paperOnly:false: snapshot hides trial availability')
    assert(!existsSync(unlockedModel+'.paper-trial.sqlite'),'paperOnly:false: refusals create no trial storage')
    assert.equal(readFileSync(unlockedPaper,'utf8'),ledger,'paperOnly:false: refusals leave the simulated ledger unchanged')
    await close()
  }
  await close()
  assert.equal(fake.state.submitted.length + fake.state.cancelled.length,0)
  console.log('PASS: local trial operator-only, disk drift and 120s expiry stop apply and revert, no clock or restart revival, redaction, one commit, mode fence, restart and rollback; 15 flat + 15 unverified excluded, no token; T4 panel/tool × apply/revert read failure invalidates each old confirmation after restore; T5 consistent reads keep fresh credential, old/new/replay 400/200/400 with one generation after restart, no privilege gain; trading scores and orders unchanged; F5 weekly follow-up tool/panel/preview agree on eight weeks, only-empty and only-earlier cases, Chinese text names every non-empty Monday with direction and both worse weeks, cross-week consistent reads keep the original revert credential, expiry/mode fences write nothing, rollback reverses follow-ups, replays 400 and simulated orders unchanged; S5 seeded S1/S2 direct disk swaps are LEDGER/refused, restored old tickets are 400/409, fresh restart on reordered ledger keeps the same panel/tool report, unchanged control applies/reverts once 200 then replay 400 without broker or learning writes; V6 both actions commit once at 119999ms after a cross-week read and fail closed at 120000ms with unchanged storage on deny/replay; V5 paperOnly:false rejects tool/panel with no storage write; unavailable ledger text/JSON carry no coverage')
} finally { Date.now=wall; await close(); fake.restore(); cleanup() }
