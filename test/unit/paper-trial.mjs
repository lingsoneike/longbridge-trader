import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import { createPaperTrial } from '../../lib/paper-trial.js'
import { trialLedger, addPair } from '../trial-ledger.mjs'
const s = suite('paper-trial')
function setup(n=30) {
  const paper = trialLedger(n), file = join(s.dir('trial'),'trial.sqlite')
  const env = { locked:true, mode:'paper', epoch:1, time:Date.now(), elapsed:0 }
  const open = () => createPaperTrial({ file, paper, scope:()=>env, now:()=>env.time, monotonicNow:()=>env.elapsed })
  return { paper, file, env, open, ...open() }
}
const accept = ({token}) => ({ token, change:'apply', confirm:'APPLY_PAPER_TRIAL' })
const rollback = ({token}) => ({ token, change:'revert', confirm:'REVERT_PAPER_TRIAL' })
function previewVote(a,change) { return (change==='apply'?accept:rollback)(a.inspect(true)) }
function seeded(change) {
  const a=setup()
  if (change==='revert') assert.equal(a.commit(accept(a.inspect(true))).generation,1)
  return a
}
function dbBytes(a) { return existsSync(a.file)?readFileSync(a.file):null }
function expectSpent(a,vote,change,label,actor=a) {
  const saved=dbBytes(a), expected=change==='apply'?0:1
  for (let i=0;i<2;i++) assert.throws(()=>actor.commit(vote),{code:'TRIAL_CONFIRM'},`${label}: rejection ${i+1} must be TRIAL_CONFIRM`)
  assert.deepEqual(dbBytes(a),saved,`${label}: rejected confirmations must not change trial bytes`)
  const reopened=a.open(), view=reopened.inspect()
  assert.equal(view.generation,expected,`${label}: generation after reopening`)
  assert.equal(view.token,undefined,`${label}: reopening must not issue a token`)
  assert.deepEqual(dbBytes(a),saved,`${label}: reopening must not change trial bytes`)
  assert.throws(()=>reopened.commit(vote),{code:'TRIAL_CONFIRM'},`${label}: reopened instance must not revive the old confirmation`)
  assert.deepEqual(dbBytes(a),saved,`${label}: reopened rejection must not change trial bytes`)
}
s.test('agent preview is read-only; human approval never changes ledger or persists private evidence',()=>{
  const a=setup(), original=structuredClone(a.paper)
  const review=a.inspect(true)
  assert.equal(review.code,'READY')
  assert.equal(review.canApply,true)
  assert.equal(review.validation.n,9)
  assert.ok(review.validation.before > review.validation.after)
  assert.equal(a.inspect().token,undefined)
  assert.equal(existsSync(a.file),false)
  assert.doesNotMatch(JSON.stringify(review),/PRIVATE|700.HK|P000/)
  assert.throws(()=>a.commit(accept(a.inspect())),{code:'TRIAL_CONFIRM'})
  assert.throws(()=>a.commit(rollback(review)),{code:'TRIAL_CONFIRM'})
  assert.equal(a.commit(accept(review)).generation,1)
  assert.throws(()=>a.commit(accept(review)),{code:'TRIAL_CONFIRM'})
  assert.deepEqual(a.paper,original)
  assert.equal(readFileSync(a.file).includes('PRIVATE'),false)
})
s.test('rollback after reopening retains validation exclusions and compares only new decisions',()=>{
  const a=setup()
  a.commit(accept(a.inspect(true)))
  const next=a.open()
  assert.equal(next.inspect().followUp.n,0)
  addPair(a.paper,31,a.env.time+1)
  a.env.time+=5000
  const view=next.inspect(true)
  assert.equal(view.followUp.n,1)
  assert.equal(view.canRevert,true)
  assert.equal(view.canApply,false)
  assert.equal(next.commit(rollback(view)).generation,2)
  const restored=a.open().inspect(true)
  assert.equal(restored.canRevert,false)
  assert.equal(restored.canApply,false)
  assert.equal(restored.parameters.span,0.45)
  assert.equal(restored.token,undefined)
})
s.test('mode, epoch, clock, expiry, changed samples or concurrent commit invalidate approvals',()=>{
  for(const edit of [a=>a.env.epoch++,a=>a.env.time--,a=>a.env.time+=120000,a=>a.paper.state.orders[0].claimedConfidence=0.94,
    a=>a.paper.state.orders[0].claimedConfidence=0.950001,
    a=>a.paper.state.cash.HKD++,a=>a.paper.state.createdAt='2025-01-02T00:00:00Z']) {
    const a=setup(), vote=accept(a.inspect(true)); edit(a)
    assert.throws(()=>a.commit(vote),{code:'TRIAL_CHANGED'})
    assert.equal(existsSync(a.file),false)
  }
  const a=setup(), other=a.open(), first=accept(a.inspect(true)), second=accept(other.inspect(true))
  a.commit(first)
  assert.throws(()=>other.commit(second),{code:'TRIAL_CHANGED'})
  a.env.mode='broker-paper'
  assert.throws(()=>other.inspect(),{code:'TRIAL_SCOPE'})
  a.env.mode='paper'; a.env.locked=false
  assert.throws(()=>a.inspect(true),{code:'TRIAL_SCOPE'})
})
s.test('elapsed time expires both votes even if the wall clock barely moves',()=>{
  const a=setup(), preview=a.inspect(true), vote=accept(preview)
  assert.equal(preview.expiresAt,a.env.time+120000)
  assert.doesNotMatch(JSON.stringify(preview),/monotonic|elapsed/)
  a.env.elapsed=119999; a.env.time++
  assert.equal(a.inspect().code,'READY')
  a.env.elapsed=120000
  assert.throws(()=>a.commit(vote),{code:'TRIAL_CHANGED'})
  assert.equal(existsSync(a.file),false)
  assert.throws(()=>a.commit(vote),{code:'TRIAL_CONFIRM'})
  const valid=accept(a.inspect(true))
  a.env.elapsed+=119999; a.env.time+=119999
  assert.equal(a.commit(valid).generation,1)
  const back=rollback(a.inspect(true))
  a.env.elapsed+=120000
  assert.throws(()=>a.commit(back),{code:'TRIAL_CHANGED'})
  assert.equal(a.open().inspect().generation,1)
})
s.test('observed expiry or rollback cannot be undone by returning the clock to the window',()=>{
  for (const field of ['time','elapsed']) for(const change of [120000,500]) {
    const a=setup(), vote=accept(a.inspect(true)), start=a.env[field]
    a.env[field]+=change; a.inspect()
    a.env[field]=start+250; a.inspect()
    a.env[field]=start+501
    assert.throws(()=>a.commit(vote),{code:'TRIAL_CONFIRM'})
    assert.equal(existsSync(a.file),false)
  }
})
s.test('on reopening a trial never offer a rollback before the persisted change',()=>{
  const a=setup(); a.commit(accept(a.inspect(true)))
  const bytes=readFileSync(a.file), trial=a.open()
  a.env.time--
  assert.throws(()=>trial.inspect(true),{code:'TRIAL_CHANGED'})
  assert.deepEqual(readFileSync(a.file),bytes)
  a.env.time++
  assert.equal(trial.commit(rollback(trial.inspect(true))).generation,2)
})
s.test('bad time readings cannot issue or approve a trial',()=>{
  for(const field of ['elapsed','time']) for(const bad of [NaN,Infinity,-1]) {
    const a=setup(), vote=accept(a.inspect(true))
    a.env[field]=bad
    assert.throws(()=>a.commit(vote),{code:'TRIAL_CHANGED'})
    assert.throws(()=>a.inspect(true),{code:'TRIAL_CHANGED'})
    assert.equal(existsSync(a.file),false)
  }
})
s.test('expiry during preview or inside the write transaction leaves no committed change',()=>{
  const a=setup();let elapsed=0, inside=false
  const trial=createPaperTrial({file:a.file,paper:a.paper,scope:()=>a.env,now:()=>a.env.time,
    monotonicNow:()=>inside && existsSync(a.file)?120000:elapsed})
  const original=a.paper.state.orders
  Object.defineProperty(a.paper.state,'orders',{get(){elapsed=120000;return original},configurable:true})
  assert.throws(()=>trial.inspect(true),{code:'TRIAL_CHANGED'})
  Object.defineProperty(a.paper.state,'orders',{value:original})
  elapsed=0
  const vote=accept(trial.inspect(true)); inside=true
  assert.throws(()=>trial.commit(vote),{code:'TRIAL_CHANGED'})
  assert.throws(()=>trial.commit(vote),{code:'TRIAL_CONFIRM'})
  assert.equal(a.open().inspect().generation,0)
  // A failed first transaction must not make later approvals impossible.
  inside=false
  assert.equal(trial.commit(accept(trial.inspect(true))).generation,1)
  const first=trial.inspect()
  // SQLite's rollback journal appears only once the replacement is written.
  const retry=createPaperTrial({file:a.file,paper:a.paper,scope:()=>a.env,now:()=>a.env.time,
    monotonicNow:()=>existsSync(a.file+'-journal')?120000:0})
  const back=rollback(retry.inspect(true))
  assert.throws(()=>retry.commit(back),{code:'TRIAL_CHANGED'})
  assert.deepEqual(a.open().inspect(),first)
  assert.equal(trial.commit(rollback(trial.inspect(true))).generation,2)
})
s.test('insufficient history, invalid evidence, tied times and incompatible ledgers fail closed',()=>{
  const a=setup(1)
  assert.equal(a.inspect(true).code,'NOT_ENOUGH_SAMPLES')
  a.paper.state.orders[0].evidenceSnapshot=[]
  assert.equal(a.inspect(true).excluded,1)
  a.paper.state.orders[0].book='shadow'
  assert.equal(a.inspect(true).code,'LEDGER')
  const b=setup()
  b.paper.state.orders[42].createdAt=b.paper.state.orders[41].filledAt
  assert.equal(b.inspect(true).code,'OVERLAP')
  assert.equal(b.inspect().quality.overlaps,1)
  assert.equal(b.inspect().validation,undefined)
  assert.equal(b.inspect(true).token,undefined)
  writeFileSync(b.file,'broken storage')
  assert.throws(()=>b.inspect(true),{code:'TRIAL_STORAGE'})
  assert.equal(readFileSync(b.file,'utf8'),'broken storage')
})

function setResult(paper,index,pnl,reported=pnl) {
  const sell = paper.state.orders[index*2+1]
  paper.state.cash.HKD += 102 + pnl - sell.notional
  sell.notional = sell.avgFillPrice = 102 + pnl
  sell.realizedPnl = reported
}
s.test('a ledger of flat results cannot validate a candidate; mismatched signs fail even inside the cash tolerance',()=>{
  const a=setup()
  for(let i=0;i<30;i++) setResult(a.paper,i,i%2 ? 0 : 1e-10)
  const view=a.inspect(true)
  assert.equal(view.samples,0)
  assert.equal(view.quality.reasons.flat,30)
  assert.equal(view.token,undefined)
  assert.equal(view.canApply,false)
  setResult(a.paper,0,0.000001,-0.000001)
  setResult(a.paper,1,0.000001,0)
  a.paper.state.orders[4].realizedPnl=500
  setResult(a.paper,3,0.01)
  const next=a.inspect()
  assert.equal(next.quality.reasons.mismatch,3)
  assert.equal(next.quality.reasons.flat,26)
  assert.equal(next.samples,1)
  assert.equal(existsSync(a.file),false)
})
s.test('reject malformed evidence before normalization, require one verified source and count one reason per cycle',()=>{
  const a=setup(12), get=i=>a.paper.state.orders[2*i]
  get(0).evidenceSnapshot[0].tier='invented'
  get(1).evidenceSnapshot[0].direction='up'
  get(2).evidenceSnapshot[0].site=' '
  get(3).evidenceSnapshot[0].freshness=0.049
  delete get(4).evidenceSnapshot[0].verified
  get(5).evidenceSnapshot.push({...get(5).evidenceSnapshot[0],site:'private'})
  get(6).evidenceSnapshot=Array.from({length:7},(_,i)=>({...get(6).evidenceSnapshot[0],site:'source'+i}))
  get(7).evidenceSnapshot[0].verified=false
  get(8).claimedConfidence=null; get(8).evidenceSnapshot=[]
  get(9).claimedConfidence=0.000001
  get(10).evidenceSnapshot.push({...get(10).evidenceSnapshot[0],site:'second',verified:false})
  const view=a.inspect()
  assert.deepEqual(view.quality.reasons,{timing:0,structure:0,confidence:2,evidence:7,unverified:1,mismatch:0,flat:0})
  assert.equal(view.excluded,10)
  assert.equal(view.samples,2)
  assert.doesNotMatch(JSON.stringify(view),/PRIVATE|700.HK|inputDigest|site|P000|token/)
})
s.test('same tick cannot manufacture an intermediate flat; different symbols at the same instant remain separate',()=>{
  const a=setup(2), rows=a.paper.state.orders
  rows[2].createdAt=rows[2].filledAt=rows[1].filledAt
  const first=a.inspect()
  assert.equal(first.quality.reasons.timing,1)
  assert.equal(first.samples,0)
  ;[rows[1],rows[2]]=[rows[2],rows[1]]
  assert.deepEqual(a.inspect(),first)
  rows[1].symbol=rows[3].symbol='5.HK'
  assert.equal(a.inspect().samples,2)
  assert.equal(a.inspect().quality.symbols,2)
  rows[3].createdAt=rows[0].filledAt
  assert.equal(a.inspect().quality.reasons.timing,1)
})
s.test('count open positions separately, not as losses or exclusions; use the latest 500 valid cycles',()=>{
  const a=setup(503),state=a.paper.state
  const last=state.orders.pop()
  state.positions[last.symbol]={book:'paper',symbol:last.symbol,currency:'HKD',quantity:1,avgCost:101}
  state.cash.HKD-=98
  state.orders[1002].evidenceSnapshot=[]
  const view=a.inspect()
  assert.equal(view.samples,500)
  assert.equal(view.older,1)
  assert.equal(view.quality.open,1)
  assert.equal(view.excluded,1)
  assert.equal(view.quality.training,350)
  assert.equal(view.quality.reserved,150)
  assert.equal(view.quality.decisionDays,1)
  assert.equal(view.quality.symbols,1)
})
s.test('T1: an observed raw round change with the same public counts permanently invalidates old apply and revert confirmations',()=>{
  for (const change of ['apply','revert']) {
    const a=seeded(change), original=structuredClone(a.paper.state), vote=previewVote(a,change)
    a.paper.state.orders[0].claimedConfidence=0.950001
    const changed=a.inspect()
    assert.equal(changed.samples,30)
    assert.equal(changed.token,undefined)
    if (change==='apply') assert.equal(changed.canApply,true)
    a.paper.state=structuredClone(original)
    const restored=a.inspect()
    assert.equal(restored.samples,30)
    assert.equal(restored.token,undefined)
    if (change==='apply') assert.equal(restored.code,'READY')
    expectSpent(a,vote,change,`observed raw confidence ${change}`)
  }
})
s.test('T1: an extra valid round observed and then removed leaves old apply and revert confirmations unusable',()=>{
  for (const change of ['apply','revert']) {
    const a=seeded(change), original=structuredClone(a.paper.state), vote=previewVote(a,change)
    addPair(a.paper,31,a.env.time+1)
    a.env.time+=5000
    const changed=a.inspect()
    assert.equal(changed.samples,31)
    assert.equal(changed.token,undefined)
    a.paper.state=structuredClone(original)
    const restored=a.inspect()
    assert.equal(restored.samples,30)
    assert.equal(restored.token,undefined)
    if (change==='apply') assert.equal(restored.code,'READY')
    expectSpent(a,vote,change,`observed extra round ${change}`)
  }
})
s.test('T1: unchanged reads through both entries preserve one valid confirmation without exposing internals',()=>{
  const a=setup(), preview=a.inspect(true), vote=accept(preview)
  const first=a.inspect(), second=a.inspect()
  assert.deepEqual(first,second)
  assert.equal(first.generation,0)
  assert.equal(first.samples,30)
  assert.doesNotMatch(JSON.stringify([first,second]),/token|expiresAt|version|inputDigest|PRIVATE/)
  assert.equal(existsSync(a.file),false)
  assert.equal(a.commit(vote).generation,1)
  assert.throws(()=>a.commit(vote),{code:'TRIAL_CONFIRM'})
})
s.test('T1: a change first discovered at submit rejects old apply and revert confirmations once, then restoring the ledger does not revive them',()=>{
  for (const change of ['apply','revert']) for (const [kind,edit] of [
    ['raw confidence',a=>{a.paper.state.orders[0].claimedConfidence=0.950001}],
    ['extra round',a=>{addPair(a.paper,31,a.env.time+1);a.env.time+=5000}],
  ]) {
    const a=seeded(change), original=structuredClone(a.paper.state), vote=previewVote(a,change)
    edit(a)
    assert.throws(()=>a.commit(vote),{code:'TRIAL_CHANGED'},`${change}/${kind}: first submit must be TRIAL_CHANGED`)
    a.paper.state=structuredClone(original)
    assert.equal(a.inspect().samples,30)
    expectSpent(a,vote,change,`submit-first ${change}/${kind}`)
  }
})
s.test('T2: repeated reads before any trial database exists neither create storage nor consume the confirmation',()=>{
  const a=setup(), vote=accept(a.inspect(true))
  for (let i=0;i<3;i++) {
    const view=a.inspect()
    assert.equal(view.generation,0)
    assert.equal(view.canRevert,false)
  }
  assert.equal(existsSync(a.file),false)
  assert.equal(a.commit(vote).generation,1)
  assert.throws(()=>a.commit(vote),{code:'TRIAL_CONFIRM'})
})
s.test('T2: a generation committed elsewhere, observed, then removed from storage still invalidates the old apply confirmation',()=>{
  const a=setup(), other=a.open(), vote=accept(a.inspect(true)), otherVote=accept(other.inspect(true))
  a.env.time+=1000
  assert.equal(other.commit(otherVote).generation,1)
  const seen=a.inspect()
  assert.equal(seen.generation,1)
  assert.equal(seen.token,undefined)
  rmSync(a.file)
  assert.equal(a.inspect().generation,0)
  expectSpent(a,vote,'apply','observed other-instance generation apply')
})
s.test('T2: a newer generation observed and then restored in storage cannot authorize an old revert',()=>{
  const a=setup()
  assert.equal(a.commit(accept(a.inspect(true))).generation,1)
  const applied=readFileSync(a.file)
  for (let i=0;i<2;i++) assert.equal(a.inspect().generation,1)
  assert.deepEqual(readFileSync(a.file),applied)
  const other=a.open(), vote=rollback(a.inspect(true)), otherVote=rollback(other.inspect(true))
  a.env.time+=1000
  assert.equal(other.commit(otherVote).generation,2)
  const seen=a.inspect()
  assert.equal(seen.generation,2)
  assert.equal(seen.canRevert,false)
  writeFileSync(a.file,applied)
  assert.equal(a.inspect().generation,1)
  expectSpent(a,vote,'revert','observed newer generation revert')
})
s.test('T2: an existing trial database that disappears and returns during a read invalidates an old revert confirmation',()=>{
  const a=setup()
  assert.equal(a.commit(accept(a.inspect(true))).generation,1)
  const applied=readFileSync(a.file), vote=rollback(a.inspect(true))
  rmSync(a.file)
  const hidden=a.inspect()
  assert.equal(hidden.generation,0)
  assert.equal(hidden.canRevert,false)
  writeFileSync(a.file,applied)
  assert.equal(a.inspect().generation,1)
  expectSpent(a,vote,'revert','observed missing database revert')
})
s.test('T3: observed epoch or account-ledger identity changes invalidate old apply and revert confirmations even after restoration',()=>{
  for (const change of ['apply','revert']) for (const kind of ['epoch','account ledger']) {
    const a=seeded(change), original=structuredClone(a.paper.state), vote=previewVote(a,change)
    if (kind==='epoch') a.env.epoch++
    else a.paper.state.createdAt='2025-01-02T00:00:00Z'
    const changed=a.inspect()
    assert.equal(changed.token,undefined,`${kind}/${change}: changed report must not issue a token`)
    a.paper.state=structuredClone(original)
    a.env.epoch=1
    assert.equal(a.inspect().token,undefined,`${kind}/${change}: restored report must not issue a token`)
    expectSpent(a,vote,change,`${kind} ${change}`)
  }
})
s.test('T3: out-of-scope checks keep TRIAL_SCOPE and invalidate old apply and revert confirmations for later restore',()=>{
  for (const change of ['apply','revert']) for (const kind of ['locked','mode']) {
    const a=seeded(change), vote=previewVote(a,change)
    if (kind==='locked') a.env.locked=false
    else a.env.mode='broker-paper'
    assert.throws(()=>a.inspect(),{code:'TRIAL_SCOPE'},`${kind}/${change}: scope failure must stay TRIAL_SCOPE`)
    a.env.locked=true
    a.env.mode='paper'
    assert.equal(a.inspect().token,undefined,`${kind}/${change}: restored report must not issue a token`)
    if (change==='apply') assert.equal(a.inspect().code,'READY')
    expectSpent(a,vote,change,`out of scope ${kind} ${change}`)
  }
})
s.test('T3: a throwing scope callback keeps its original error and still invalidates old apply and revert confirmations',()=>{
  for (const change of ['apply','revert']) {
    const a=seeded(change); let failure
    const trial=createPaperTrial({file:a.file,paper:a.paper,scope:()=>{if(failure) throw failure;return a.env},
      now:()=>a.env.time,monotonicNow:()=>a.env.elapsed})
    const vote=previewVote(trial,change)
    failure=new Error('scope offline')
    assert.throws(()=>trial.inspect(),err=>err===failure,`${change}: original scope error must be preserved`)
    failure=null
    assert.equal(trial.inspect().token,undefined,`${change}: restored report must not issue a token`)
    expectSpent(a,vote,change,`throwing scope ${change}`,trial)
  }
})
s.test('T3: storage read failures invalidate pending approvals for apply and revert and restoring storage does not revive them',()=>{
  for (const change of ['apply','revert']) {
    const a=seeded(change), saved=dbBytes(a), vote=previewVote(a,change)
    writeFileSync(a.file,'broken storage')
    assert.throws(()=>a.inspect(),{code:'TRIAL_STORAGE'})
    if (saved) writeFileSync(a.file,saved)
    else rmSync(a.file)
    assert.equal(a.inspect().generation,change==='apply'?0:1)
    expectSpent(a,vote,change,`storage read failure ${change}`)
  }
})
s.test('T3: consistent reads at 119999ms keep the approval, at 120000ms expire it, and reads never renew the deadline',()=>{
  for (const field of ['time','elapsed']) {
    const a=setup(), vote=accept(a.inspect(true)), start=a.env[field]
    a.env[field]+=60000
    assert.equal(a.inspect().code,'READY')
    a.env[field]=start+119999
    const view=a.inspect()
    assert.equal(view.code,'READY')
    assert.equal(view.canApply,true)
    assert.equal(existsSync(a.file),false)
    a.env[field]=start+120000
    assert.equal(a.inspect().code,'READY')
    assert.throws(()=>a.commit(vote),{code:'TRIAL_CONFIRM'})
    assert.equal(existsSync(a.file),false)
  }
})
s.test('T3: revert confirmations survive consistent reads at 119999ms but direct submission at 120000ms is CHANGED then CONFIRM for both clocks and never rewrites history',()=>{
  for (const field of ['time','elapsed']) {
    const valid=seeded('revert'), validStart=valid.env[field], validVote=rollback(valid.inspect(true))
    valid.env[field]=validStart+119999
    assert.equal(valid.inspect().canRevert,true,`${field}: consistent read at 119999ms must keep revert`)
    assert.equal(valid.commit(validVote).generation,2,`${field}: revert inside the window must succeed`)

    const a=seeded('revert'), start=a.env[field], before=readFileSync(a.file), vote=rollback(a.inspect(true))
    a.env[field]=start+119999
    const view=a.inspect()
    assert.equal(view.canRevert,true,`${field}: consistent read at 119999ms`)
    assert.equal(view.generation,1)
    assert.equal(view.token,undefined)
    a.env[field]=start+120000
    assert.throws(()=>a.commit(vote),{code:'TRIAL_CHANGED'},`${field}: direct submit at 120000ms without a read`)
    assert.throws(()=>a.commit(vote),{code:'TRIAL_CONFIRM'},`${field}: repeated submit after expiry`)
    assert.deepEqual(readFileSync(a.file),before,`${field}: expired submits must not change trial bytes`)
    const reopened=a.open(), late=reopened.inspect()
    assert.equal(late.generation,1,`${field}: generation after reopening`)
    assert.equal(late.token,undefined,`${field}: reopening must not issue a token`)
    assert.deepEqual(readFileSync(a.file),before,`${field}: reopening must not change trial bytes`)
    assert.throws(()=>reopened.commit(vote),{code:'TRIAL_CONFIRM'},`${field}: reopening must not revive the expired revert`)
    assert.deepEqual(readFileSync(a.file),before,`${field}: rejected revert must not change trial bytes`)
  }
})
s.test('binding: an observed filled-input change while outcomes are null invalidates the old revert confirmation and restoring inputs does not revive it',()=>{
  const masks = {
    adjustment:a=>a.paper.state.adjustments.push({symbol:'700.HK',kind:'split',ratio:2,at:'2025-01-02T00:00:00.000Z',ordersRescaled:0}),
    cash:a=>{a.paper.state.cash.HKD++},
  }
  for (const [kind,mask] of Object.entries(masks)) {
    const a=seeded('revert'); mask(a)
    const preview=a.inspect(true), vote=rollback(preview)
    assert.equal(preview.samples,null,`${kind}: outcomes must stay null, not empty samples`)
    assert.equal(preview.canApply,false)
    assert.equal(preview.canRevert,true)
    const original=structuredClone(a.paper.state)
    addPair(a.paper,31,Date.parse('2025-01-03T00:00:00Z'))
    const changed=a.inspect()
    assert.equal(changed.samples,null,`${kind}: changed report must keep null outcomes`)
    assert.equal(changed.canRevert,true,`${kind}: revert eligibility must not change`)
    assert.equal(changed.token,undefined)
    a.paper.state=structuredClone(original)
    const restored=a.inspect()
    assert.equal(restored.samples,null)
    assert.equal(restored.token,undefined)
    expectSpent(a,vote,'revert',`null outcomes observed ${kind}`)
  }
})
s.test('binding: a filled-input change first discovered at submit while outcomes are null is CHANGED, then CONFIRM after restoring inputs',()=>{
  const masks = {
    adjustment:a=>a.paper.state.adjustments.push({symbol:'700.HK',kind:'split',ratio:2,at:'2025-01-02T00:00:00.000Z',ordersRescaled:0}),
    cash:a=>{a.paper.state.cash.HKD++},
  }
  for (const [kind,mask] of Object.entries(masks)) {
    const a=seeded('revert'); mask(a)
    const preview=a.inspect(true), vote=rollback(preview)
    assert.equal(preview.samples,null)
    assert.equal(preview.canRevert,true)
    const original=structuredClone(a.paper.state), before=readFileSync(a.file)
    addPair(a.paper,31,Date.parse('2025-01-03T00:00:00Z'))
    assert.throws(()=>a.commit(vote),{code:'TRIAL_CHANGED'},`${kind}: first submit must detect filled-input drift`)
    assert.deepEqual(readFileSync(a.file),before,`${kind}: rejected submit must not change trial bytes`)
    a.paper.state=structuredClone(original)
    assert.equal(a.inspect().samples,null)
    expectSpent(a,vote,'revert',`null outcomes submit-first ${kind}`)
  }
})
s.test('binding: consistent reads with null outcomes keep a valid revert and allow the normal rollback',()=>{
  const masks = {
    adjustment:a=>a.paper.state.adjustments.push({symbol:'700.HK',kind:'split',ratio:2,at:'2025-01-02T00:00:00.000Z',ordersRescaled:0}),
    cash:a=>{a.paper.state.cash.HKD++},
  }
  for (const [kind,mask] of Object.entries(masks)) {
    const a=seeded('revert'); mask(a)
    const preview=a.inspect(true)
    assert.equal(preview.samples,null,`${kind}: null outcomes must not be reported as zero samples`)
    assert.equal(preview.canApply,false)
    assert.equal(preview.canRevert,true,`${kind}: revert must still be offered`)
    const vote=rollback(preview), consistent=a.inspect()
    assert.equal(consistent.generation,1)
    assert.equal(consistent.samples,null)
    assert.equal(consistent.canRevert,true)
    assert.equal(consistent.token,undefined)
    assert.equal(a.commit(vote).generation,2,`${kind}: consistent read must keep the valid revert`)
    assert.equal(a.open().inspect().generation,2)
  }
})
s.test('screen the follow-up cohort again after approval, using Beijing decision dates',()=>{
  const a=setup()
  a.env.time=Date.parse('2025-01-01T15:59:00Z')
  a.commit(accept(a.inspect(true)))
  addPair(a.paper,31,a.env.time+1000)
  addPair(a.paper,32,a.env.time+60000)
  addPair(a.paper,33,a.env.time+120000)
  addPair(a.paper,34,a.env.time+180000)
  setResult(a.paper,32,0)
  a.paper.state.orders[66].evidenceSnapshot[0].verified=false
  a.env.time+=200000
  const view=a.open().inspect()
  assert.equal(view.followUp.n,2)
  assert.ok(view.followUp.before>view.followUp.after)
  assert.equal(view.quality.decisionDays,2)
  assert.equal(view.quality.reasons.flat,1)
  assert.equal(view.quality.reasons.unverified,1)
  assert.equal(view.canApply,false)
  assert.equal(view.canRevert,true)
})
// F1 fixtures. Beijing wall-clock text is converted explicitly so the host zone
// cannot move a decision between weeks. Expected Brier literals are hand-calculated
// from the fitted predictions: old 0.5 + 0.45 * 0.95 = 0.9275, new 0.5 + 0.42 * 0.95 = 0.899.
// loss: 0.9275^2 = 0.86025625 / 0.899^2 = 0.808201; win: 0.0725^2 = 0.00525625 / 0.101^2 = 0.010201.
const bj = text => Date.parse(`${text}+08:00`)
const F1_LOSS = Object.freeze({ before: 0.860256, after: 0.808201 })
const F1_WIN = Object.freeze({ before: 0.005256, after: 0.010201 })
const F1_MONDAYS = ['2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14']
const F1_PHASES = ['before','before','before','before','change','after','after','after']
const F1_EMPTY = Object.freeze({ n:0, decisionDays:0, symbols:0, before:null, after:null })
function f1Week(i, cell = F1_EMPTY) {
  return { monday:F1_MONDAYS[i], current:i === F1_MONDAYS.length - 1, phase:F1_PHASES[i], ...cell }
}
function f1Weeks() { return F1_MONDAYS.map((_, i) => f1Week(i)) }
function followUpBase({ change = '2026-11-29T12:00:00', read = '2026-12-17T15:00:00' } = {}) {
  const a = setup()
  a.env.time = bj(change)
  const approval = a.inspect(true)
  assert.equal(approval.generation, 0, 'fixture: starts before any scoring change')
  assert.equal(approval.canApply, true, 'fixture: the default 30 closed rounds must validate a candidate')
  assert.equal(a.commit(accept(approval)).generation, 1, 'fixture: trial apply reaches generation 1')
  a.env.time = bj(read)
  return a
}
function addRound(a, number, { at, ...options } = {}) {
  return addFilledRound(a, number, { decision:bj(at), buyFill:bj(at), sellFill:bj(at) + 1000, ...options })
}
// A closed round whose decision, buy fill and sell fill fall on explicit Beijing
// wall-clock instants: proves attribution uses the decision, never either fill.
function addTimedRound(a, number, { decision, buyFill, sellFill, ...options }) {
  return addFilledRound(a, number, { decision:bj(decision), buyFill:bj(buyFill), sellFill:bj(sellFill), ...options })
}
function addFilledRound(a, number, { decision, buyFill, sellFill, win = false, symbol = '700.HK', claimed, flat = false, unverified = false }) {
  const index = a.paper.state.orders.length / 2
  addPair(a.paper, number, buyFill)
  const [buy, sell] = a.paper.state.orders.slice(-2)
  buy.createdAt = new Date(decision).toISOString()
  sell.createdAt = sell.filledAt = new Date(sellFill).toISOString()
  if (symbol !== '700.HK') buy.symbol = sell.symbol = symbol
  if (claimed !== undefined) buy.claimedConfidence = claimed
  if (unverified) buy.evidenceSnapshot = [{ ...buy.evidenceSnapshot[0], verified:false }]
  if (win) setResult(a.paper, index, 3)
  if (flat) setResult(a.paper, index, 0)
  return a
}
// One still-open filled buy: no sell exists yet, so it is unfinished rather than closed.
function addOpen(a, at, symbol) {
  const paper = a.paper
  const time = new Date(bj(at)).toISOString()
  paper.state.orders.push({
    id:`P${String(++paper.state.seq).padStart(6,'0')}`, symbol, currency:'HKD', mode:'paper', book:'paper', status:'Filled',
    createdAt:time, filledAt:time, side:'Buy', quantity:1, filledQuantity:1, avgFillPrice:100, fees:{ total:1 }, notional:100,
    claimedConfidence:0.95, evidenceSnapshot:[{ tier:'filing', freshness:1, site:'PRIVATE', direction:'bullish', verified:true }],
    realizedPnl:0, note:'PRIVATE open position',
  })
  paper.state.cash.HKD -= 101
  paper.state.positions[symbol] = { symbol, currency:'HKD', book:'paper', quantity:1 }
  return a
}
function f3Weeks(mondays, phases, cells = {}) {
  return mondays.map((monday, i) => ({ monday, current:i === mondays.length - 1, phase:phases[i], ...(cells[i] ?? F1_EMPTY) }))
}
const F1_LOSS_CELL = Object.freeze({ n:1, decisionDays:1, symbols:1, ...F1_LOSS })
s.test('F1: one improving overall follow-up hides opposite weekly directions in three synthetic ledgers',()=>{
  const build = kind => {
    const a = followUpBase()
    const days = kind === 'A' ? ['2026-11-30','2026-12-01'] : ['2026-11-30','2026-12-07']
    const wins = kind === 'C' ? [true,true,true,true,false,false,false,false] : [false,false,false,false,true,true,true,true]
    for (let i = 0; i < 8; i++) addRound(a, 31 + i, { at:`${i < 4 ? days[0] : days[1]}T10:0${i}:00`, win:wins[i] })
    return a.open().inspect()
  }
  const report = { A:build('A'), B:build('B'), C:build('C') }
  for (const name of ['A','B','C']) {
    const view = report[name]
    assert.equal(view.samples, 38, `${name}: all 38 closed cycles stay valid`)
    assert.equal(view.code, 'OVERLAP', `${name}: unchanged code`)
    assert.equal(view.canApply, false, `${name}: unchanged apply flag`)
    assert.equal(view.canRevert, true, `${name}: unchanged revert flag`)
    assert.equal(view.quality.training, 26, `${name}: pre-split`)
    assert.equal(view.quality.reserved, 12, `${name}: holdout`)
    assert.equal(view.quality.overlaps, 4, `${name}: overlaps`)
    // (4 * 0.86025625 + 4 * 0.00525625) / 8 = 0.43275625 -> 0.432756
    // (4 * 0.808201    + 4 * 0.010201)    / 8 = 0.409201
    assert.deepEqual(view.followUp, { n:8, before:0.432756, after:0.409201 }, `${name}: overall total still improves on the same 8 rounds`)
  }
  const withoutWeeks = name => { const { followUpWeeks, ...rest } = report[name]; return rest }
  assert.deepEqual(withoutWeeks('A'), withoutWeeks('B'), 'existing public report stays identical between A and B')
  assert.deepEqual(withoutWeeks('B'), withoutWeeks('C'), 'existing public report stays identical between B and C')
  const expected = { A:f1Weeks(), B:f1Weeks(), C:f1Weeks() }
  expected.A[5] = f1Week(5, { n:8, decisionDays:2, symbols:1, before:0.432756, after:0.409201 })
  expected.A = { weeks:expected.A, prior:0, weeksWithSamples:1 }
  expected.B[5] = f1Week(5, { n:4, decisionDays:1, symbols:1, ...F1_LOSS })
  expected.B[6] = f1Week(6, { n:4, decisionDays:1, symbols:1, ...F1_WIN })
  expected.B = { weeks:expected.B, prior:0, weeksWithSamples:2 }
  expected.C[5] = f1Week(5, { n:4, decisionDays:1, symbols:1, ...F1_WIN })
  expected.C[6] = f1Week(6, { n:4, decisionDays:1, symbols:1, ...F1_LOSS })
  expected.C = { weeks:expected.C, prior:0, weeksWithSamples:2 }
  for (const name of ['A','B','C']) assert.deepEqual(report[name].followUpWeeks, expected[name], `${name}: weekly rows, Beijing Mondays, phases and directions`)
})
s.test('F1: 3 losses and 1 win sum rounds rather than equal-weight weekly means',()=>{
  const a = followUpBase()
  for (let i = 0; i < 3; i++) addRound(a, 31 + i, { at:`2026-11-30T10:0${i}:00` })
  addRound(a, 34, { at:'2026-12-07T10:03:00', win:true })
  const view = a.open().inspect()
  assert.equal(view.samples, 34)
  assert.equal(view.code, 'HOLDOUT_EXHAUSTED')
  assert.equal(view.canApply, false)
  assert.equal(view.canRevert, true)
  // (3 * 0.86025625 + 0.00525625) / 4 = 0.64650625 -> 0.646506
  // (3 * 0.808201    + 0.010201)    / 4 = 0.608701
  assert.deepEqual(view.followUp, { n:4, before:0.646506, after:0.608701 }, 'overall total is computed from the 4 rounds')
  const weeks = f1Weeks()
  weeks[5] = f1Week(5, { n:3, decisionDays:1, symbols:1, ...F1_LOSS })
  weeks[6] = f1Week(6, { n:1, decisionDays:1, symbols:1, ...F1_WIN })
  assert.deepEqual(view.followUpWeeks, { weeks, prior:0, weeksWithSamples:2 }, 'week with only wins worsens while overall improves')
})
s.test('F1: concentrated same-week two days two symbols keep equal predictions flat and overall rounds unequal to weekly means',()=>{
  const a = followUpBase()
  // claimed 0.6 is below both caps (0.9275 / 0.899), so both models predict 0.6.
  addRound(a, 31, { at:'2026-11-30T10:00:00', claimed:0.6 })
  addRound(a, 32, { at:'2026-11-30T10:01:00', claimed:0.6, win:true })
  addRound(a, 33, { at:'2026-12-01T10:02:00', claimed:0.6, symbol:'5.HK' })
  addRound(a, 34, { at:'2026-12-07T10:03:00', claimed:0.6, win:true, symbol:'5.HK' })
  const view = a.open().inspect()
  assert.equal(view.samples, 34)
  assert.equal(view.code, 'HOLDOUT_EXHAUSTED')
  assert.equal(view.canApply, false)
  assert.equal(view.canRevert, true)
  // p = 0.6 for both models: win error 0.16, loss error 0.36.
  // First week: (0.36 + 0.36 + 0.16) / 3 = 0.293333...; second week: 0.16;
  // overall from 4 rounds: (0.36 + 0.36 + 0.16 + 0.16) / 4 = 0.26 (not (0.293333 + 0.16) / 2).
  assert.deepEqual(view.followUp, { n:4, before:0.26, after:0.26 }, 'equal predictions give an exactly flat overall comparison')
  const weeks = f1Weeks()
  weeks[5] = f1Week(5, { n:3, decisionDays:2, symbols:2, before:0.293333, after:0.293333 })
  weeks[6] = f1Week(6, { n:1, decisionDays:1, symbols:1, before:0.16, after:0.16 })
  assert.deepEqual(view.followUpWeeks, { weeks, prior:0, weeksWithSamples:2 }, 'dedupe days and symbols per week; flat errors reported as equal numbers')
})
s.test('F2: decision-week attribution, excluded outcomes, same-day dedupe and order independence',()=>{
  const build = shuffled => {
    const a = followUpBase()
    // Contract boundary is the Sunday-to-Monday midnight in Beijing (UTC+8): 2026-11-29T16:00Z.
    const steps = [
      () => addTimedRound(a, 31, { decision:'2026-11-29T11:59:59.999', buyFill:'2026-11-29T12:05:00.000', sellFill:'2026-11-30T09:00:00.000', symbol:'1.HK' }),
      () => addTimedRound(a, 32, { decision:'2026-11-29T12:00:00.000', buyFill:'2026-11-29T12:05:01.000', sellFill:'2026-11-30T09:01:00.000', symbol:'2.HK' }),
      () => addTimedRound(a, 33, { decision:'2026-11-29T12:00:00.001', buyFill:'2026-11-29T12:05:02.000', sellFill:'2026-12-02T10:00:00.000', symbol:'3690.HK' }),
      () => addTimedRound(a, 34, { decision:'2026-12-06T23:59:59.999', buyFill:'2026-12-07T00:00:00.000', sellFill:'2026-12-07T00:00:01.000', symbol:'5.HK' }),
      () => addTimedRound(a, 35, { decision:'2026-12-07T00:00:00.000', buyFill:'2026-12-07T00:00:02.000', sellFill:'2026-12-07T00:00:03.000', symbol:'700.HK' }),
      () => addRound(a, 36, { at:'2026-12-10T10:00:00.000', flat:true }),
      () => addRound(a, 37, { at:'2026-12-10T11:00:00.000', unverified:true }),
      () => addOpen(a, '2026-12-11T10:00:00.000', '9988.HK'),
      () => addRound(a, 39, { at:'2026-12-15T10:00:00.000' }),
      () => addRound(a, 40, { at:'2026-12-15T10:01:00.000' }),
    ]
    const order = shuffled ? [4,2,7,8,0,9,6,1,5,3] : steps.map((_, i) => i)
    for (const i of order) steps[i]()
    return a
  }
  const chrono = build(false).open().inspect()
  assert.equal(chrono.samples, 37, 'all 30 old rounds plus the seven valid new rounds fill the window; only five of those are follow-up')
  assert.equal(chrono.excluded, 2, 'flat and unverified rounds are excluded from follow-up')
  assert.equal(chrono.quality.open, 1, 'the open buy is unfinished, not a closed sample')
  assert.equal(chrono.older, 0, 'nothing has left the 500 window yet')
  assert.equal(chrono.quality.reasons.flat, 1)
  assert.equal(chrono.quality.reasons.unverified, 1)
  assert.equal(chrono.quality.training, 25)
  assert.equal(chrono.quality.reserved, 12)
  assert.equal(chrono.quality.overlaps, 7)
  assert.equal(chrono.code, 'HOLDOUT_EXHAUSTED')
  assert.equal(chrono.canApply, false)
  assert.equal(chrono.canRevert, true)
  assert.deepEqual(chrono.followUp, { n:5, before:0.860256, after:0.808201 }, 'only the five after-change valid rounds count')
  const expected = f1Weeks()
  expected[4] = f1Week(4, { ...F1_LOSS_CELL })
  expected[5] = f1Week(5, { ...F1_LOSS_CELL })
  expected[6] = f1Week(6, { ...F1_LOSS_CELL })
  expected[7] = f1Week(7, { n:2, decisionDays:1, symbols:1, ...F1_LOSS })
  assert.deepEqual(chrono.followUpWeeks, { weeks:expected, prior:0, weeksWithSamples:4 }, 'decision-time weeks: Sunday night sells still belong to the decision week; Dec 15 rounds dedupe to one day and one symbol')
  const shuffled = build(true).open().inspect()
  assert.deepEqual(shuffled, chrono, 'adding the same rounds in shuffled order changes nothing in the public report')
})
s.test('F3a: change on a Monday boundary, then a frozen ledger ages out after nine weeks',()=>{
  const a = followUpBase({ change:'2026-11-30T00:00:00.000', read:'2026-12-03T15:00:00.000' })
  addRound(a, 31, { at:'2026-11-30T10:00:00.000' })
  const view1 = a.open().inspect()
  assert.equal(view1.samples, 31)
  assert.equal(view1.older, 0)
  assert.equal(view1.excluded, 0)
  assert.equal(view1.quality.training, 21)
  assert.equal(view1.quality.reserved, 10)
  assert.equal(view1.quality.overlaps, 9)
  assert.equal(view1.code, 'HOLDOUT_EXHAUSTED')
  assert.equal(view1.canApply, false)
  assert.equal(view1.canRevert, true)
  assert.deepEqual(view1.followUp, { n:1, before:0.860256, after:0.808201 })
  const mondays = ['2026-10-12','2026-10-19','2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30']
  const phases = ['before','before','before','before','before','before','before','change']
  const expected1 = f3Weeks(mondays, phases, { 7:{ ...F1_LOSS_CELL } })
  assert.deepEqual(view1.followUpWeeks, { weeks:expected1, prior:0, weeksWithSamples:1 }, 'the change week is the current week and only its first Monday is the change phase')
  a.env.time += 3600000
  assert.deepEqual(a.open().inspect(), view1, 'reading again later in the same week changes nothing')
  a.env.time = bj('2027-01-25T10:00:00.000')
  const view2 = a.open().inspect()
  assert.deepEqual(a.inspect(), view2, 'repeated read at the ninth week is stable')
  assert.equal(view2.samples, 31)
  assert.equal(view2.older, 0)
  assert.deepEqual(view2.followUp, { n:1, before:0.860256, after:0.808201 }, 'overall follow-up still covers the original decision week')
  const nextMondays = ['2026-12-07','2026-12-14','2026-12-21','2026-12-28','2027-01-04','2027-01-11','2027-01-18','2027-01-25']
  const expected2 = f3Weeks(nextMondays, Array(8).fill('after'))
  assert.deepEqual(view2.followUpWeeks, { weeks:expected2, prior:1, weeksWithSamples:0 }, 'stored samples never expire, but the change week has slid out of the eight displayed weeks and is counted as prior')
  const { followUpWeeks: w1, ...rest1 } = view1
  const { followUpWeeks: w2, ...rest2 } = view2
  assert.deepEqual(rest2, rest1, 'only the weekly window changed; every other field is identical')
})
s.test('F3b: earliest-week boundaries use the Beijing decision instant and the change week can slide out',()=>{
  const a = followUpBase({ change:'2026-10-25T12:00:00.000', read:'2026-12-17T15:00:00.000' })
  addTimedRound(a, 31, { decision:'2026-10-25T23:59:59.999', buyFill:'2026-10-26T00:00:00.500', sellFill:'2026-10-26T00:00:01.500', symbol:'1.HK' })
  addTimedRound(a, 32, { decision:'2026-10-26T00:00:00.000', buyFill:'2026-10-26T00:00:02.000', sellFill:'2026-10-26T00:00:03.000', symbol:'2.HK' })
  addTimedRound(a, 34, { decision:'2026-12-13T23:59:59.999', buyFill:'2026-12-14T00:00:00.500', sellFill:'2026-12-14T00:00:01.500', symbol:'5.HK' })
  addTimedRound(a, 33, { decision:'2026-12-14T00:00:00.000', buyFill:'2026-12-14T00:00:02.000', sellFill:'2026-12-14T00:00:03.000', symbol:'3690.HK' })
  const view = a.open().inspect()
  assert.equal(view.samples, 34)
  assert.equal(view.code, 'HOLDOUT_EXHAUSTED')
  assert.equal(view.canApply, false)
  assert.equal(view.canRevert, true)
  assert.deepEqual(view.followUp, { n:4, before:0.860256, after:0.808201 })
  const cells = { 0:{ ...F1_LOSS_CELL }, 6:{ ...F1_LOSS_CELL }, 7:{ ...F1_LOSS_CELL } }
  const expected = f3Weeks(F1_MONDAYS, Array(8).fill('after'), cells)
  assert.deepEqual(view.followUpWeeks, { weeks:expected, prior:1, weeksWithSamples:3 }, 'a decision one millisecond before the window is prior even though it filled inside; a Sunday-night decision stays in its week; Monday midnight opens the current week')
  assert.equal(view.followUpWeeks.weeks.reduce((sum, week) => sum + week.n, 0) + view.followUpWeeks.prior, view.followUp.n, 'displayed weeks plus prior cover the whole follow-up cohort')
  assert.equal(view.followUpWeeks.weeks.filter(week => week.current).length, 1)
})
s.test('F3c: 501 new rounds fill a 500-sample window with 499 in one week and one prior',()=>{
  const a = followUpBase({ change:'2026-10-20T12:00:00.000', read:'2026-12-17T15:00:00.000' })
  // E1 and E2 were both decided before the retained window; E2 fills only after it opens,
  // so prior attribution follows the decision, not the fill or the close.
  addTimedRound(a, 31, { decision:'2026-10-24T10:00:00.000', buyFill:'2026-10-24T10:00:00.500', sellFill:'2026-10-24T10:00:01.500' })
  addTimedRound(a, 32, { decision:'2026-10-25T10:00:00.000', buyFill:'2026-10-26T00:00:00.500', sellFill:'2026-10-26T00:00:01.500' })
  const start = bj('2026-10-26T10:00:00.000')
  for (let i = 0; i < 499; i++) addPair(a.paper, 33 + i, start + i * 60000)
  const view = a.open().inspect()
  assert.equal(view.samples, 500, 'window holds at most 500 valid rounds')
  assert.equal(view.older, 31, '31 earliest closed rounds fell out of the window (30 old + E1)')
  assert.equal(view.excluded, 0)
  assert.equal(view.quality.open, 0)
  assert.deepEqual(view.followUp, { n:500, before:0.860256, after:0.808201 })
  assert.equal(view.quality.training, 350)
  assert.equal(view.quality.reserved, 150)
  assert.equal(view.quality.overlaps, 0)
  assert.equal(view.code, 'READY')
  assert.equal(view.canApply, true)
  assert.equal(view.canRevert, true)
  assert.deepEqual(view.validation, { n:150, before:0.808201, after:0.75777 }, 'holdout is the newest 150 unconsumed rounds; against the current span 0.42 (error 0.808201) candidate span 0.39 gives cap 0.8705 and error 0.75777025')
  assert.deepEqual(view.candidate, { span:0.39, second:0.6, third:0.4 })
  assert.deepEqual(view.parameters, { span:0.42, second:0.6, third:0.4 })
  const expected = f3Weeks(F1_MONDAYS, Array(8).fill('after'), { 0:{ n:499, decisionDays:1, symbols:1, ...F1_LOSS } })
  assert.deepEqual(view.followUpWeeks, { weeks:expected, prior:1, weeksWithSamples:1 }, 'the earliest displayed week holds 499 rounds on one day and one symbol; only E2 is prior; E1 left the retained 500')
})
// F4: follow-up survives a full human lifecycle. A decision before the change
// never enters the cohort even if it filled after it; a decision after a
// rollback starts a fresh baseline, and the same kind of loss reverses the
// error direction because the restored model is less confident than the old one.
const F4_MONDAYS = ['2026-10-05','2026-10-12','2026-10-19','2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23']
const F4_PHASES = ['before','before','before','before','before','before','before','change']
s.test('F4: preview, apply, read, rollback, reopen and a new same-kind loss reverse the follow-up direction',()=>{
  const a = setup()
  a.env.time = bj('2026-11-29T12:00:00.000')
  const zero = a.inspect(true)
  assert.equal(zero.generation,0)
  assert.equal(zero.canApply,true)
  assert.equal(zero.canRevert,false)
  assert.equal(zero.samples,30)
  assert.equal('followUp' in zero,false,'generation zero has no changed model to follow up')
  assert.equal('followUpWeeks' in zero,false,'generation zero has no follow-up weeks')
  assert.equal(a.commit(accept(zero)).generation,1)

  const afterApply = a.open().inspect()
  assert.equal(afterApply.generation,1)
  assert.deepEqual(afterApply.parameters,{ span:0.42, second:0.6, third:0.4 })
  assert.equal(afterApply.canRevert,true)
  assert.equal(afterApply.followUp.n,0)
  assert.equal(afterApply.followUp.before,null,'no post-change result can score the previous model yet')
  assert.equal(afterApply.followUp.after,null)
  assert.deepEqual(afterApply.followUpWeeks, {
    weeks:f3Weeks(F4_MONDAYS,F4_PHASES),
    prior:0, weeksWithSamples:0,
  }, 'an applied trial with no later decision still displays the change week, empty and with null errors')

  // A decision before the change is excluded even though it filled after it.
  addTimedRound(a,31,{ decision:'2026-11-29T11:00:00.000', buyFill:'2026-11-29T13:00:00.000', sellFill:'2026-11-29T13:00:01.000' })
  a.env.time = bj('2026-11-29T13:05:00.000')
  const onlyEarlier = a.open().inspect()
  assert.equal(onlyEarlier.samples,31,'the earlier decision is a valid sample')
  assert.deepEqual(onlyEarlier.followUp,{ n:0, before:null, after:null },'but an earlier decision is not a follow-up result')
  assert.deepEqual(onlyEarlier.followUpWeeks, { weeks:f3Weeks(F4_MONDAYS,F4_PHASES), prior:0, weeksWithSamples:0 })
  assert.equal(onlyEarlier.canRevert,true)

  // First real follow-up: one loss after the change improves the score.
  addTimedRound(a,32,{ decision:'2026-11-29T13:10:00.000', buyFill:'2026-11-29T13:10:01.000', sellFill:'2026-11-29T13:10:02.000' })
  a.env.time = bj('2026-11-29T14:00:00.000')
  const beforeRollback = a.open().inspect()
  assert.equal(beforeRollback.generation,1)
  assert.equal(beforeRollback.samples,32)
  assert.deepEqual(beforeRollback.followUp,{ n:1, before:0.860256, after:0.808201 },'only the post-change decision is scored')
  assert.deepEqual(beforeRollback.followUpWeeks, {
    weeks:f3Weeks(F4_MONDAYS,F4_PHASES,{ 7:{ ...F1_LOSS_CELL } }),
    prior:0, weeksWithSamples:1,
  },'the loss falls into the displayed change week, a Sunday-night decision in its own week')

  // Human rollback: the baseline moves to the approval instant.
  a.env.time = bj('2026-11-29T14:05:00.000')
  const rollbackView = a.inspect(true)
  assert.equal(rollbackView.canRevert,true)
  assert.equal(a.commit(rollback(rollbackView)).generation,2)

  // Reopen after rollback: the pre-rollback loss is not carried into the new baseline.
  a.env.time = bj('2026-11-29T14:10:00.000')
  const reopened = a.open().inspect(true)
  assert.equal(reopened.generation,2)
  assert.deepEqual(reopened.parameters,{ span:0.45, second:0.6, third:0.4 })
  assert.equal(reopened.canRevert,false)
  assert.deepEqual(reopened.followUp,{ n:0, before:null, after:null },'a result decided before the rollback is not follow-up for the restored model')
  assert.deepEqual(reopened.followUpWeeks, {
    weeks:f3Weeks(F4_MONDAYS,F4_PHASES),
    prior:0, weeksWithSamples:0,
  },'no pre-rollback sample is counted in any week')
  assert.equal(reopened.samples,32,'the ledger still holds the earlier closed rounds')

  // A fresh loss after the rollback: the restored span 0.45 predicts a higher
  // loss probability (0.9275) than span 0.42 (0.899), so its squared error grows.
  addRound(a,33,{ at:'2026-11-29T14:15:00.000' })
  a.env.time = bj('2026-11-29T15:00:00.000')
  const afterNewLoss = a.open().inspect()
  assert.equal(afterNewLoss.generation,2)
  assert.equal(afterNewLoss.samples,33)
  assert.deepEqual(afterNewLoss.parameters,{ span:0.45, second:0.6, third:0.4 })
  assert.equal(afterNewLoss.canRevert,false)
  assert.deepEqual(afterNewLoss.followUp,{ n:1, before:0.808201, after:0.860256 },'the post-rollback loss is worse under the restored model: direction reverses')
  assert.deepEqual(afterNewLoss.followUpWeeks, {
    weeks:f3Weeks(F4_MONDAYS,F4_PHASES,{ 7:{ n:1, decisionDays:1, symbols:1, before:0.808201, after:0.860256 } }),
    prior:0, weeksWithSamples:1,
  },'only the new post-rollback loss is displayed, in the change week, with reversed direction')
  assert.equal('token' in afterNewLoss,false,'ordinary reads never return a confirmation token')
})
s.test('F4: unreplayable ledgers omit weekly fields and unreadable trial storage fails closed',()=>{
  const a = followUpBase()
  addRound(a,31,{ at:'2026-11-30T10:00:00.000' })
  const good = a.open().inspect()
  assert.equal(good.samples,31)
  assert.equal(good.followUpWeeks.weeksWithSamples,1,'fixture: weekly fields are present before damage')
  a.paper.state.cash.HKD += 1
  const broken = a.open().inspect()
  assert.equal(broken.code,'LEDGER')
  assert.equal(broken.canApply,false)
  assert.equal(broken.canRevert,true,'rollback eligibility does not depend on a readable evaluation; a future approved revert still binds the frozen filled inputs')
  assert.equal(broken.token,undefined)
  assert.equal(broken.generation,1,'the stored generation is still reported')
  assert.equal(broken.samples,null)
  assert.equal(broken.excluded,null)
  assert.equal(broken.older,null)
  for (const key of ['quality','validation','followUp','followUpWeeks']) assert.equal(key in broken,false,`${key} must be absent when the ledger cannot be replayed`)

  // Storage that cannot be authenticated also voids a previously issued confirmation.
  const b = followUpBase()
  addRound(b,31,{ at:'2026-11-30T10:00:00.000' })
  const preview = b.inspect(true)
  assert.equal(preview.generation,1)
  assert.equal(preview.followUp.n,1)
  assert.ok(preview.token,'fixture: a revert can be approved after a later loss')
  const vote = rollback(preview)
  const saved = dbBytes(b)
  assert.ok(saved?.length > 0)
  writeFileSync(b.file,'broken storage')
  assert.throws(()=>b.inspect(),{ code:'TRIAL_STORAGE' })
  assert.equal(readFileSync(b.file,'utf8'),'broken storage','a failed read never repairs or replaces storage')
  writeFileSync(b.file,saved)
  assert.throws(()=>b.commit(vote),{ code:'TRIAL_CONFIRM' },'restoring readable storage does not revive the old revert confirmation')
  const reopened = b.open()
  assert.deepEqual(dbBytes(b),saved,'the rejected confirmation changed nothing')
  assert.throws(()=>reopened.commit(vote),{ code:'TRIAL_CONFIRM' },'a reopened instance cannot revive it either')
  const restored = reopened.inspect()
  assert.equal(restored.generation,1)
  assert.equal(restored.canRevert,true,'a fresh preview is still possible after recovery')
  assert.deepEqual(restored.followUp,{ n:1, before:0.860256, after:0.808201 },'the original trial remain intact after recovery')
  assert.equal(restored.followUpWeeks.weeksWithSamples,1)
})
await s.run()
