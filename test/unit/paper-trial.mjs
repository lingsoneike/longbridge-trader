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
  const withoutNewReadTimeViews = name => {
    const { followUpWeeks, sampleCoverage, ...rest } = report[name]
    return rest
  }
  assert.deepEqual(withoutNewReadTimeViews('A'), withoutNewReadTimeViews('B'), 'existing public report stays identical between A and B')
  assert.deepEqual(withoutNewReadTimeViews('B'), withoutNewReadTimeViews('C'), 'existing public report stays identical between B and C')
  const prior = { n:30, training:26, reserved:4, overlaps:4 }
  assert.deepEqual(report.A.sampleCoverage, coverageFor(F1_MONDAYS, {
    rows:{ 5:{ n:8, training:0, reserved:8, overlaps:0 } }, prior,
  }), 'A retains all eight new rounds in the November 30 week; only four old reserved rounds overlap')
  for (const name of ['B','C']) {
    assert.deepEqual(report[name].sampleCoverage, coverageFor(F1_MONDAYS, {
      rows:{ 5:{ n:4, training:0, reserved:4, overlaps:0 }, 6:{ n:4, training:0, reserved:4, overlaps:0 } }, prior,
    }), `${name}: the same eight new rounds split into two weekly rows; the old report is unchanged`)
  }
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
  assert.deepEqual(view1.sampleCoverage, coverageFor(mondays, {
    rows:{ 7:{ n:1, training:0, reserved:1, overlaps:0 } },
    prior:{ n:30, training:21, reserved:9, overlaps:9 },
  }), 'the new round is a non-overlapping reserved sample in the change week; nine old reserved rounds remain prior overlaps')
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
  assert.deepEqual(view2.sampleCoverage, coverageFor(nextMondays, {
    prior:{ n:31, training:21, reserved:10, overlaps:9 },
  }), 'when the change week ages out, all 31 retained samples are prior with the same global bins and nine old overlaps')
  const { followUpWeeks: w1, sampleCoverage: c1, ...rest1 } = view1
  const { followUpWeeks: w2, sampleCoverage: c2, ...rest2 } = view2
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

// S1/S2: the real 501-round cohort from the D01 record.  Round 31 (P000061 buy,
// P000062 sell, 700.HK) and round 32 (P000063 buy, P000064 sell, 9988.HK)
// close on the same millisecond at the left edge of the 500-sample window.
// `swapWins` keeps every ID, timestamp and ledger amount internally consistent
// while assigning the profit to the other tied round.
function tieBoundaryCohort({ swapWins = false } = {}) {
  const a = setup()
  a.env.time = bj('2026-11-29T12:00:00')
  const approval = a.inspect(true)
  assert.equal(approval.code,'READY')
  assert.equal(approval.generation,0)
  assert.equal(a.commit(accept(approval)).generation,1)
  const start = bj('2026-12-07T10:00:00')
  for (let i = 0; i < 501; i++) {
    addPair(a.paper, 31 + i, start + Math.max(i - 1, 0) * 60000)
    const [buy, sell] = a.paper.state.orders.slice(-2)
    if (i === 0) buy.createdAt = new Date(start - 7 * 86400000).toISOString()
    if (i === 1) buy.symbol = sell.symbol = '9988.HK'
    const win = swapWins ? (i === 0 || (i >= 2 && i <= 313)) : (i >= 1 && i <= 313)
    if (win) {
      sell.avgFillPrice = sell.notional = 105
      sell.realizedPnl = 3
      a.paper.state.cash.HKD += 6
    }
  }
  a.env.time = bj('2026-12-17T15:00:00')
  return a
}
const STABLE_REPORT_KEYS = ['code','canApply','canRevert','samples','excluded','older','parameters','candidate',
  'validation','quality','followUp','followUpWeeks']
const reportFields = view => Object.fromEntries(STABLE_REPORT_KEYS.map(key => [key, view[key]]))
function fixedSeedShuffle(orders, seed = 0x5eed1234) {
  let state = seed >>> 0
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
  for (let i = orders.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[orders[i],orders[j]] = [orders[j],orders[i]]
  }
}
const TIE_ORDER_VARIANTS = {
  original: orders => { void orders },
  reverseAll: orders => { orders.reverse() },
  swapSells: orders => { [orders[61],orders[63]] = [orders[63],orders[61]] },
  swapBuys: orders => { [orders[60],orders[62]] = [orders[62],orders[60]] },
  fixedSeedShuffle: orders => fixedSeedShuffle(orders),
}
function assertFixedS1(view, label) {
  const zero = { timing:0, structure:0, confidence:0, evidence:0, unverified:0, mismatch:0, flat:0 }
  assert.equal(view.code,'NO_IMPROVEMENT',`${label}: candidate must not improve`)
  assert.equal(view.canApply,false,`${label}: cannot apply a tie-only conclusion`)
  assert.equal(view.canRevert,true,`${label}: the original trial still offers rollback`)
  assert.equal(view.samples,500,`${label}: window keeps 500 valid rounds`)
  assert.equal(view.excluded,0,`${label}: no valid round is reclassified as excluded`)
  assert.equal(view.older,31,`${label}: 30 pre-change rounds + the dropped P000062`)
  assert.deepEqual(view.candidate,{ span:0.42, second:0.6, third:0.4 },`${label}: assessed candidate span 0.42`)
  assert.deepEqual(view.parameters,{ span:0.42, second:0.6, third:0.4 },`${label}: the unchanged current model is still presented separately`)
  assert.deepEqual(view.validation,{ n:150, before:0.808201, after:0.808201 },`${label}: fresh holdout does not improve`)
  assert.deepEqual(view.quality,{ reasons:zero, open:0, training:350, reserved:150, overlaps:0,
    minTraining:20, minFresh:8, symbols:2, decisionDays:1 },`${label}: unchanged public quality`)
  assert.deepEqual(view.followUp,{ n:500, before:0.325026, after:0.308653 },`${label}: overall later rounds`)
  const week = (monday,current,phase,cell={ n:0, decisionDays:0, symbols:0, before:null, after:null }) =>
    ({ monday, current, phase, ...cell })
  const occupied = { n:500, decisionDays:1, symbols:2, before:0.325026, after:0.308653 }
  assert.deepEqual(view.followUpWeeks,{
    weeks:[
      week('2026-10-26',false,'before'), week('2026-11-02',false,'before'),
      week('2026-11-09',false,'before'), week('2026-11-16',false,'before'),
      week('2026-11-23',false,'change'), week('2026-11-30',false,'after'),
      week('2026-12-07',false,'after',occupied), week('2026-12-14',true,'after'),
    ],
    prior:0, weeksWithSamples:1,
  },`${label}: the dropped round is not counted in its earlier decision week`)
  assert.equal('token' in view,false,`${label}: an ordinary report never exposes an approval`)
  assert.equal(view.generation,1,`${label}: a read never advances the generation`)
}
s.test('S1/D01: 501-round tie boundary always retains P000064, keeps the original conclusion and refuses application',()=>{
  for (const [name, permute] of Object.entries(TIE_ORDER_VARIANTS)) {
    const a = tieBoundaryCohort()
    assert.equal(a.paper.state.orders[61].id,'P000062')
    assert.equal(a.paper.state.orders[63].id,'P000064')
    assert.equal(a.paper.state.orders[61].filledAt,a.paper.state.orders[63].filledAt)
    const originalOrderIds = a.paper.state.orders.map(order => order.id)
    permute(a.paper.state.orders)
    if (name === 'fixedSeedShuffle') assert.notDeepEqual(a.paper.state.orders.map(order => order.id),originalOrderIds,
      'fixed-seed shuffle must actually change the raw order')
    const before = readFileSync(a.file)
    const trial = a.open()
    const ordinary = trial.inspect()
    assertFixedS1(ordinary,name)
    assert.deepEqual(readFileSync(a.file),before,`${name}: a read never writes the trial store`)
    const preview = trial.inspect(true)
    assert.deepEqual(reportFields(preview),reportFields(ordinary),`${name}: preview shares the same public report`)
    assert.equal(typeof preview.token,'string',`${name}: preview issues a confirmation credential for the pending revert`)
    assert.ok(preview.token.length > 0,`${name}: preview token is non-empty`)
    assert.equal(preview.canApply,false,`${name}: preview cannot be approved for application`)
    assert.throws(()=>trial.commit(accept(preview)),{code:'TRIAL_CONFIRM'},`${name}: the same instance refuses an application vote`)
    assert.deepEqual(readFileSync(a.file),before,`${name}: a refused application writes nothing`)
    assert.equal(a.open().inspect().generation,1,`${name}: never advances generation`)
  }
})
s.test('S2/fixed order is not a fixed conclusion: swapping only the tied wins still retains P000064 and becomes READY',()=>{
  for (const [name, permute] of Object.entries(TIE_ORDER_VARIANTS)) {
    const a = tieBoundaryCohort({ swapWins:true })
    permute(a.paper.state.orders)
    const before = readFileSync(a.file)
    const view = a.open().inspect()
    assert.equal(view.code,'READY',`${name}: swapping the tied results keeps the same retained cohort and yields a ready candidate`)
    assert.equal(view.canApply,true,`${name}: a genuine candidate remains eligible`)
    assert.equal(view.canRevert,true,`${name}: rollback eligibility is unchanged`)
    assert.equal(view.samples,500,`${name}: still keeps the same 500 positions`)
    assert.equal(view.excluded,0,`${name}: no newly excluded round`)
    assert.equal(view.older,31,`${name}: the dropped winner is still outside the window`)
    assert.deepEqual(view.parameters,{ span:0.42, second:0.6, third:0.4 },`${name}: the current model is untouched`)
    assert.deepEqual(view.candidate,{ span:0.41, second:0.6, third:0.4 },`${name}: the assessed candidate span is 0.41`)
    assert.deepEqual(view.validation,{ n:150, before:0.808201, after:0.79121 },`${name}: holdout improves after swap`)
    assert.deepEqual(view.quality.reasons,{ timing:0, structure:0, confidence:0, evidence:0, unverified:0, mismatch:0, flat:0 })
    assert.equal(view.quality.training,350)
    assert.equal(view.quality.reserved,150)
    assert.equal(view.quality.overlaps,0)
    assert.deepEqual(view.followUp,{ n:500, before:0.326736, after:0.310249 },`${name}: totals follow the retained rounds`)
    assert.equal(view.followUpWeeks.weeksWithSamples,1)
    assert.deepEqual(view.followUpWeeks.weeks[5],{ monday:'2026-11-30', current:false, phase:'after', n:0,
      decisionDays:0, symbols:0, before:null, after:null },`${name}: no winner resurrected in the older week`)
    assert.deepEqual(view.followUpWeeks.weeks[6],{ monday:'2026-12-07', current:false, phase:'after', n:500,
      decisionDays:1, symbols:2, before:0.326736, after:0.310249 },`${name}: the current-week cohort is the same 500`)
    assert.equal('token' in view,false)
    assert.equal(view.generation,1,`${name}: an ordinary read is still unapproved and does not advance generation`)
    assert.equal(a.open().inspect().generation,1)
    assert.equal(a.open().inspect().canApply,true)
    assert.deepEqual(readFileSync(a.file),before,`${name}: reading never changes stored trial bytes`)
  }
  // Swapping only the two sell IDs (leaving each position, amount and decision
  // week where it is) assigns the older win to P000064 and the newer loss to
  // P000062.  The loss is therefore dropped on its ID, not protected by its
  // buy ID or price.  The retained set is original S1: P000064 win + 499 later.
  const a = tieBoundaryCohort({ swapWins:true })
  ;[a.paper.state.orders[61].id,a.paper.state.orders[63].id] = [a.paper.state.orders[63].id,a.paper.state.orders[61].id]
  assert.equal(a.paper.state.orders[61].id,'P000064')
  assert.equal(a.paper.state.orders[63].id,'P000062')
  assert.equal(a.paper.state.orders[61].realizedPnl,3)
  assert.equal(a.paper.state.orders[63].realizedPnl,-3)
  const before = readFileSync(a.file)
  const view = a.open().inspect()
  assert.equal(view.code,'NO_IMPROVEMENT',`sell-ID-only swap: dropping the newer loss reverses the conclusion`)
  assert.equal(view.canApply,false)
  assert.equal(view.canRevert,true)
  assert.equal(view.samples,500)
  assert.equal(view.excluded,0)
  assert.equal(view.older,31)
  assert.deepEqual(view.parameters,{ span:0.42, second:0.6, third:0.4 })
  assert.deepEqual(view.candidate,{ span:0.42, second:0.6, third:0.4 },`sell-ID-only swap: the candidate is no longer the 0.41 interval`)
  assert.deepEqual(view.validation,{ n:150, before:0.808201, after:0.808201 })
  assert.deepEqual(view.followUp,{ n:500, before:0.325026, after:0.308653 })
  assert.deepEqual(view.quality,{ reasons:ZERO_REASONS, open:0, training:350, reserved:150, overlaps:0,
    minTraining:20, minFresh:8, symbols:1, decisionDays:2 },`sell-ID-only swap: the older P000064 win and later rounds remain`)
  assert.equal(view.followUpWeeks.weeksWithSamples,2)
  assert.equal(view.followUpWeeks.prior,0)
  const weeks = view.followUpWeeks.weeks
  assert.equal(weeks[4].n,0)
  assert.deepEqual(weeks[5],{ monday:'2026-11-30', current:false, phase:'after', n:1,
    decisionDays:1, symbols:1, before:0.005256, after:0.010201 },`sell-ID-only swap: P000064 carries one prior-week win`)
  assert.deepEqual(weeks[6],{ monday:'2026-12-07', current:false, phase:'after', n:499,
    decisionDays:1, symbols:1, before:0.325667, after:0.309251 },`sell-ID-only swap: 499 current-week rounds, not 500`)
  assert.equal('token' in view,false)
  assert.equal(view.generation,1)
  assert.deepEqual(readFileSync(a.file),before)
})
const ZERO_REASONS = { timing:0, structure:0, confidence:0, evidence:0, unverified:0, mismatch:0, flat:0 }
const reportWeeks = view => view.followUpWeeks.weeks
// Three different symbols close together at the left edge of the window.  The
// decisions fall in three different Beijing weeks, so the weekly report proves
// which IDs survived rather than merely how many rows remain.
function s3TrioCohort(delayP02 = false) {
  const a = followUpBase()
  const T = bj('2026-12-07T14:00:00')
  addFilledRound(a,31,{ decision:bj('2026-11-29T13:00:00'), buyFill:bj('2026-12-07T13:00:00'),
    sellFill:T + (delayP02 ? 1 : 0), symbol:'P02.HK', win:true })
  addFilledRound(a,32,{ decision:bj('2026-11-30T10:00:00'), buyFill:bj('2026-12-07T13:00:00'),
    sellFill:T, symbol:'KEEP10.HK', win:false })
  addFilledRound(a,33,{ decision:bj('2026-12-07T12:00:00'), buyFill:bj('2026-12-07T13:00:00'),
    sellFill:T, symbol:'KEEP2.HK', win:true })
  a.paper.state.orders[61].id = 'P02'
  a.paper.state.orders[63].id = 'P10'
  a.paper.state.orders[65].id = 'P2'
  for (let j = 0; j < 498; j++) {
    addFilledRound(a,34 + j,{ decision:T + 60000 * (j + 1), buyFill:T + 60000 * (j + 1),
      sellFill:T + 60000 * (j + 1) + 1000, win:j % 2 === 1, symbol:'LATER.HK' })
  }
  return a
}
s.test('S3/string order: six permutations of P02, P10 and P2 at the same close retain P10 and P2 in their weeks',()=>{
  const a = s3TrioCohort()
  const slots = [61,63,65]
  const canonical = a.paper.state.orders
  assert.deepEqual(slots.map(i => canonical[i].id),['P02','P10','P2'])
  const sells = slots.map(i => structuredClone(canonical[i]))
  const permutations = [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]]
  for (const permutation of permutations) {
    const orders = a.paper.state.orders
    permutation.forEach((source,slot) => { orders[slots[slot]] = structuredClone(sells[source]) })
    assert.deepEqual(slots.map(i => orders[i].id),permutation.map(i => sells[i].id))
    const before = readFileSync(a.file)
    const view = a.open().inspect()
    const label = permutation.map(i => sells[i].id).join(',')
    assert.equal(view.code,'READY',`${label}: unchanged candidate conclusion`)
    assert.equal(view.canApply,true,`${label}: unchanged eligibility`)
    assert.equal(view.canRevert,true,`${label}: unchanged rollback eligibility`)
    assert.equal(view.samples,500,`${label}: keeps exactly 500 valid rounds`)
    assert.equal(view.excluded,0,`${label}: no tied valid round is excluded`)
    assert.equal(view.older,31,`${label}: exactly 30 baseline + the lexicographically smallest P02 are outside`)
    assert.deepEqual(view.validation,{ n:150, before:0.409201, after:0.38727 },`${label}: holdout is unchanged`)
    assert.deepEqual(view.followUp,{ n:500, before:0.432756, after:0.409201 },`${label}: later totals keep P10 and P2`)
    assert.deepEqual(view.quality,{ reasons:ZERO_REASONS, open:0, training:350, reserved:150, overlaps:0,
      minTraining:20, minFresh:8, symbols:3, decisionDays:2 },`${label}: quality keeps P10, P2 and the later symbol`)
    assert.equal(view.followUpWeeks.weeksWithSamples,2,`${label}: two decision weeks remain`)
    assert.equal(view.followUpWeeks.prior,0,`${label}: no earlier follow-up rows`)
    const weeks = reportWeeks(view)
    assert.equal(weeks[4].monday,'2026-11-23')
    assert.equal(weeks[4].n,0,`${label}: dropped P02 must not appear in the change week`)
    assert.deepEqual(weeks[5],{ monday:'2026-11-30', current:false, phase:'after', n:1,
      decisionDays:1, symbols:1, before:0.860256, after:0.808201 },`${label}: P10 is the only prior-week row`)
    assert.deepEqual(weeks[6],{ monday:'2026-12-07', current:false, phase:'after', n:499,
      decisionDays:1, symbols:2, before:0.4319, after:0.408401 },`${label}: P2 stays alongside 498 later rounds`)
    assert.equal(weeks.reduce((n,w) => n + w.n,0) + view.followUpWeeks.prior,view.followUp.n,`${label}: weekly rows reconcile`)
    assert.equal(view.generation,1)
    assert.equal('token' in view,false)
    assert.deepEqual(readFileSync(a.file),before,`${label}: reads never rewrite the trial store`)
  }
})
s.test('S3/1 ms later: delaying P02 past the P10/P2 tie retains P2 and P02, never the earlier-ending P10',()=>{
  const a = s3TrioCohort(true)
  assert.equal(a.paper.state.orders[61].id,'P02')
  assert.equal(new Date(a.paper.state.orders[61].filledAt).getTime(),bj('2026-12-07T14:00:00') + 1)
  assert.equal(new Date(a.paper.state.orders[63].filledAt).getTime(),bj('2026-12-07T14:00:00'))
  assert.equal(new Date(a.paper.state.orders[65].filledAt).getTime(),bj('2026-12-07T14:00:00'))
  const before = readFileSync(a.file)
  const view = a.open().inspect()
  assert.equal(view.code,'READY')
  assert.equal(view.canApply,true)
  assert.equal(view.canRevert,true)
  assert.equal(view.samples,500,`one earliest close is dropped`)
  assert.equal(view.excluded,0)
  assert.equal(view.older,31,`drops P10, not the later-ending P02 whose ID sorts first`)
  assert.deepEqual(view.parameters,{ span:0.42, second:0.6, third:0.4 })
  assert.deepEqual(view.candidate,{ span:0.39, second:0.6, third:0.4 },`the later win changes the assessed interval`)
  assert.deepEqual(view.validation,{ n:150, before:0.409201, after:0.38727 })
  assert.deepEqual(view.followUp,{ n:500, before:0.431046, after:0.407605 },`includes P02's older win; excludes P10's loss`)
  assert.deepEqual(view.quality,{ reasons:ZERO_REASONS, open:0, training:350, reserved:150, overlaps:0,
    minTraining:20, minFresh:8, symbols:3, decisionDays:2 },`P02 is now a retained symbol`)
  assert.equal(view.followUpWeeks.weeksWithSamples,2)
  assert.equal(view.followUpWeeks.prior,0)
  const weeks = reportWeeks(view)
  assert.deepEqual(weeks[4],{ monday:'2026-11-23', current:false, phase:'change', n:1,
    decisionDays:1, symbols:1, before:0.005256, after:0.010201 },`P02's win makes the change week non-empty`)
  assert.equal(weeks[5].n,0,`P10 is the one dropped round`)
  assert.deepEqual(weeks[6],{ monday:'2026-12-07', current:false, phase:'after', n:499,
    decisionDays:1, symbols:2, before:0.4319, after:0.408401 },`P2 and 498 later rounds remain`)
  assert.equal(weeks.reduce((n,w) => n + w.n,0) + view.followUpWeeks.prior,view.followUp.n)
  assert.deepEqual(readFileSync(a.file),before)
})
function s3NoTieCohort(reverseRaw) {
  const a = followUpBase()
  const T = bj('2026-12-07T10:00:00')
  for (let i = 0; i < 501; i++) {
    addFilledRound(a,31 + i,{ decision:T + i * 60000, buyFill:T + i * 60000,
      sellFill:T + i * 60000 + 1000, win:i % 3 === 0, symbol:i % 2 ? '9988.HK' : '700.HK' })
  }
  if (reverseRaw) a.paper.state.orders.reverse()
  return a
}
s.test('S3/no ties: 501 strictly ordered closes are unchanged by reversing the raw ledger',()=>{
  for (const reverseRaw of [false,true]) {
    const label = reverseRaw ? 'reversed' : 'original'
    const view = s3NoTieCohort(reverseRaw).open().inspect()
    assert.equal(view.code,'READY',`${label}: unchanged candidate conclusion`)
    assert.equal(view.canApply,true)
    assert.equal(view.canRevert,true)
    assert.equal(view.samples,500,`${label}: keeps the latest 500`)
    assert.equal(view.excluded,0)
    assert.equal(view.older,31,`${label}: drops exactly the first valid close`)
    assert.deepEqual(view.validation,{ n:150, before:0.542201, after:0.51077 })
    assert.deepEqual(view.followUp,{ n:500, before:0.576396, after:0.543265 })
    assert.deepEqual(view.quality,{ reasons:ZERO_REASONS, open:0, training:350, reserved:150, overlaps:0,
      minTraining:20, minFresh:8, symbols:2, decisionDays:1 })
    assert.equal(view.followUpWeeks.weeksWithSamples,1)
    assert.equal(view.followUpWeeks.prior,0)
    const weeks = reportWeeks(view)
    assert.equal(weeks[4].n,0)
    assert.equal(weeks[5].n,0)
    assert.deepEqual(weeks[6],{ monday:'2026-12-07', current:false, phase:'after', n:500,
      decisionDays:1, symbols:2, before:0.576396, after:0.543265 },`${label}: same-selected week and errors`)
  }
})
function s3ExcludedCohort() {
  const a = followUpBase()
  const first = bj('2026-12-01T10:00:00')
  for (let i = 0; i < 250; i++) {
    addFilledRound(a,31 + i,{ decision:first + i * 60000, buyFill:first + i * 60000,
      sellFill:first + i * 60000 + 1000, win:i % 2 === 0, symbol:i % 2 ? '9988.HK' : '700.HK' })
  }
  const second = bj('2026-12-08T10:00:00')
  for (let i = 0; i < 250; i++) {
    addFilledRound(a,281 + i,{ decision:second + i * 60000, buyFill:second + i * 60000,
      sellFill:second + i * 60000 + 1000, win:i % 3 === 0, symbol:i % 2 ? '9988.HK' : '700.HK' })
  }
  const excluded = bj('2026-12-09T10:00:00')
  for (let i = 0; i < 2; i++) {
    addFilledRound(a,531 + i,{ decision:excluded + i * 60000, buyFill:excluded + i * 60000,
      sellFill:excluded + i * 60000 + 1000, win:true, unverified:true, symbol:'BADS.HK' })
  }
  addFilledRound(a,533,{ decision:bj('2026-12-09T10:02:00'), buyFill:bj('2026-12-09T10:02:00'),
    sellFill:bj('2026-12-09T10:02:01'), flat:true, symbol:'FLAT.HK' })
  return a
}
s.test('S3/excluded: later unverified and flat rounds keep their original reasons and never displace 500 valid rounds',()=>{
  const view = s3ExcludedCohort().open().inspect()
  assert.equal(view.code,'READY')
  assert.equal(view.canApply,true)
  assert.equal(view.canRevert,true)
  assert.equal(view.samples,500,`exclusions do not consume the five-hundred slots`)
  assert.equal(view.excluded,3)
  assert.equal(view.older,30,`only the 30 pre-change baseline rounds age out`)
  assert.deepEqual(view.validation,{ n:150, before:0.542201, after:0.51077 })
  assert.deepEqual(view.followUp,{ n:500, before:0.502866, after:0.474637 })
  assert.deepEqual(view.quality,{ reasons:{ ...ZERO_REASONS, unverified:2, flat:1 }, open:0, training:350,
    reserved:150, overlaps:0, minTraining:20, minFresh:8, symbols:2, decisionDays:2 },`original reason counts are retained`)
  assert.equal(view.followUpWeeks.weeksWithSamples,2)
  assert.equal(view.followUpWeeks.prior,0)
  const weeks = reportWeeks(view)
  assert.equal(weeks[4].n,0)
  assert.deepEqual(weeks[5],{ monday:'2026-11-30', current:false, phase:'after', n:250,
    decisionDays:1, symbols:2, before:0.432756, after:0.409201 },`all 250 valid earlier-week rounds remain`)
  assert.deepEqual(weeks[6],{ monday:'2026-12-07', current:false, phase:'after', n:250,
    decisionDays:1, symbols:2, before:0.572976, after:0.540073 },`later invalid rounds are absent, not substituted`)
  assert.equal(weeks.reduce((n,w) => n + w.n,0) + view.followUpWeeks.prior,view.followUp.n)
})
function s3ShortCohort(reorder) {
  const a = followUpBase()
  const T = bj('2026-12-07T10:00:00')
  addFilledRound(a,31,{ decision:T, buyFill:T, sellFill:T + 1000, win:false, symbol:'700.HK' })
  addFilledRound(a,32,{ decision:T, buyFill:T, sellFill:T + 1000, win:true, symbol:'9988.HK' })
  addFilledRound(a,33,{ decision:bj('2026-12-08T10:00:00'), buyFill:bj('2026-12-08T10:00:00'),
    sellFill:bj('2026-12-08T10:00:01'), win:false, symbol:'700.HK' })
  if (reorder === 'swap') [a.paper.state.orders[61],a.paper.state.orders[63]] = [a.paper.state.orders[63],a.paper.state.orders[61]]
  if (reorder === 'reverse') a.paper.state.orders.reverse()
  return a
}
s.test('S3/short ledger: fewer than 500 valid rounds are all kept, including a cross-symbol tie, and reopening after reorder agrees',()=>{
  const reports = {}
  for (const reorder of ['canonical','swap','reverse']) {
    const a = s3ShortCohort(reorder)
    const before = readFileSync(a.file)
    const first = a.open().inspect()
    const reopened = a.open().inspect()
    const view = reportFields(first)
    assert.equal(view.code,'HOLDOUT_EXHAUSTED',`${reorder}: unchanged candidate outcome`)
    assert.equal(view.canApply,false,`${reorder}: cannot apply`)
    assert.equal(view.samples,33,`${reorder}: all 30 baseline + 3 new valid rounds are kept`)
    assert.equal(view.excluded,0)
    assert.equal(view.older,0,`${reorder}: no row is truncated below the window`)
    assert.deepEqual(view.validation,undefined)
    assert.deepEqual(view.followUp,{ n:3, before:0.575256, after:0.542201 })
    assert.deepEqual(view.quality,{ reasons:ZERO_REASONS, open:0, training:23, reserved:10, overlaps:7,
      minTraining:20, minFresh:8, symbols:2, decisionDays:3 },`${reorder}: both tied symbols and all three days are present`)
    assert.equal(view.followUpWeeks.weeksWithSamples,1)
    assert.equal(view.followUpWeeks.prior,0)
    const weeks = reportWeeks(first)
    assert.equal(weeks[4].n,0)
    assert.deepEqual(weeks[6],{ monday:'2026-12-07', current:false, phase:'after', n:3,
      decisionDays:2, symbols:2, before:0.575256, after:0.542201 },`${reorder}: all 3 rounds share the current decision week`)
    assert.equal(weeks.reduce((n,w) => n + w.n,0) + first.followUpWeeks.prior,first.followUp.n,`${reorder}: every round is in a week`)
    assert.deepEqual(reportFields(reopened),view,`${reorder}: reopening at the same instant agrees`)
    assert.deepEqual(readFileSync(a.file),before,`${reorder}: reads do not rewrite storage`)
    reports[reorder] = view
  }
  assert.deepEqual(reports.swap,reports.canonical,`swapping the tied closes keeps every public field`)
  assert.deepEqual(reports.reverse,reports.canonical,`reversing the short ledger keeps every public field`)
})

// S4: the existing exclusion rules still apply after tie stabilisation.  These
// fixtures use only synthetic paper rounds; duplicate IDs and ambiguous cycles
// must stay visible as refusals rather than being silently repaired or deduped.
s.test('S4/ambiguity: a same-symbol close-then-rebuy stays excluded while another symbol at the same instant remains valid',()=>{
  const T = bj('2026-12-07T10:00:00')
  const expected = {
    code:'READY', canApply:true, canRevert:false, samples:31, excluded:1, older:0,
    parameters:{ span:0.45, second:0.6, third:0.4 },
    candidate:{ span:0.42, second:0.6, third:0.4 },
    validation:{ n:10, before:0.774756, after:0.728401 },
    quality:{ reasons:{ ...ZERO_REASONS, timing:1 }, open:0, training:21, reserved:10, overlaps:0,
      minTraining:20, minFresh:8, symbols:2, decisionDays:2 },
  }
  for (const reorder of ['canonical','reverse']) {
    const a = setup()
    a.env.time = bj('2026-12-17T15:00:00')
    // A closes 700.HK at T, then B immediately reopens and closes 700.HK at T.
    // The same-symbol entry is touched twice at one instant: one timing
    // exclusion, not two valid votes.  C closes a different symbol at T.
    addFilledRound(a,31,{ decision:bj('2026-12-07T09:00:00'), buyFill:bj('2026-12-07T09:00:00'),
      sellFill:T, win:false, symbol:'700.HK' })
    addFilledRound(a,32,{ decision:T, buyFill:T, sellFill:bj('2026-12-07T10:01:00'), win:true, symbol:'700.HK' })
    addFilledRound(a,33,{ decision:bj('2026-12-07T09:30:00'), buyFill:bj('2026-12-07T09:30:00'),
      sellFill:T, win:true, symbol:'9988.HK' })
    if (reorder === 'reverse') a.paper.state.orders.reverse()
    const before = dbBytes(a)
    const view = a.open().inspect()
    assert.equal(view.code,expected.code,`${reorder}: independent valid rounds keep the cohort evaluable`)
    assert.equal(view.canApply,expected.canApply,`${reorder}: a genuine candidate remains eligible`)
    assert.equal(view.canRevert,expected.canRevert,`${reorder}: no approved generation to revert`)
    assert.equal(view.samples,expected.samples,`${reorder}: 30 baseline + only C is valid`)
    assert.equal(view.excluded,expected.excluded,`${reorder}: A+B is still exactly one time-ambiguous cycle`)
    assert.equal(view.older,expected.older,`${reorder}: below the window nothing ages out`)
    assert.deepEqual(view.parameters,expected.parameters,`${reorder}: current model is unchanged`)
    assert.deepEqual(view.candidate,expected.candidate,`${reorder}: candidate comes from the valid cohort`)
    assert.deepEqual(view.validation,expected.validation,`${reorder}: holdout still evaluates normally`)
    assert.deepEqual(view.quality,expected.quality,`${reorder}: only timing is excluded; the independent symbol contributes`)
    assert.equal(view.followUp,undefined,`${reorder}: no approved generation is scored as follow-up`)
    assert.equal(view.followUpWeeks,undefined,`${reorder}: weekly follow-up is only for an approved generation`)
    assert.equal('token' in view,false,`${reorder}: ordinary read issues no token`)
    assert.deepEqual(dbBytes(a),before,`${reorder}: reading never writes the trial store`)
  }
})
s.test('S4/duplicate sell IDs: ledger authentication refusal remains LEDGER with no candidate, week table, token or write',()=>{
  const a = setup()
  a.env.time = bj('2026-12-17T15:00:00')
  addFilledRound(a,31,{ decision:bj('2026-11-30T10:00:00'), buyFill:bj('2026-11-30T10:00:00'),
    sellFill:bj('2026-11-30T10:00:01'), win:true })
  addFilledRound(a,32,{ decision:bj('2026-12-07T10:00:00'), buyFill:bj('2026-12-07T10:00:00'),
    sellFill:bj('2026-12-07T10:00:01'), win:false, symbol:'9988.HK' })
  const originalSellId = a.paper.state.orders[63].id
  a.paper.state.orders[63].id = 'P000062'
  assert.equal(a.paper.state.orders[61].id,'P000062')
  assert.equal(originalSellId,'P000064')
  assert.equal(a.paper.state.orders.filter(order => order.id === 'P000062' && order.side === 'Sell').length,2)
  const before = dbBytes(a)
  const trial = a.open()
  const ordinary = trial.inspect()
  assert.equal(ordinary.code,'LEDGER',`two sell fills share one order ID must fail closed, not dedupe`)
  assert.equal(ordinary.canApply,false,`LEDGER cannot be applied`)
  assert.equal(ordinary.canRevert,false,`a generation-0 ledger cannot be reverted`)
  for (const key of ['samples','excluded','older']) assert.equal(ordinary[key],null,`${key} must stay null, not a repaired count`)
  for (const key of ['quality','candidate','validation','followUp','followUpWeeks','token']) {
    assert.equal(key in ordinary,false,`${key} must be absent from a LEDGER report`)
  }
  assert.deepEqual(ordinary.parameters,{ span:0.45, second:0.6, third:0.4 },`current model can still be reported`)
  const preview = trial.inspect(true)
  assert.deepEqual(reportFields(preview),reportFields(ordinary),`preview keeps the same LEDGER report`)
  assert.equal(preview.token,undefined,`LEDGER issues no approval credential`)
  const bytesBeforeCommit = dbBytes(a)
  assert.deepEqual(bytesBeforeCommit,before,`inspection never writes storage`)
  assert.throws(()=>trial.commit(accept(preview)),{code:'TRIAL_CONFIRM'},`same instance refuses a tokenless apply`)
  assert.throws(()=>trial.commit(rollback(preview)),{code:'TRIAL_CONFIRM'},`same instance refuses a tokenless revert`)
  assert.deepEqual(dbBytes(a),before,`refused confirmations never change storage`)
  assert.equal(a.open().inspect().code,'LEDGER',`reopening reports the same refusal`)
})
// S4 boundary fixture: 30 baseline + 470 new rounds fill the 500-sample window
// exactly.  Training is the first 350, holdout the last 150.  The 350th and
// 351st closes tie at T on different symbols, so both are individually valid.
// The holdout's first decision is earlier than T, making the sole overlap real.
function boundaryOverlapCohort() {
  const a = followUpBase()
  const T = bj('2026-12-07T12:00:00')
  for (let j = 0; j < 470; j++) {
    let decision, buyFill, sellFill
    if (j < 319) {
      decision = bj('2026-11-30T09:00:00') + j * 60000
      buyFill = decision
      sellFill = decision + 1000
    } else if (j === 319) {
      decision = bj('2026-12-01T10:00:00')
      buyFill = decision
      sellFill = T
    } else if (j === 320) {
      decision = bj('2026-12-02T10:00:00')
      buyFill = decision
      sellFill = T
    } else {
      decision = T + (j - 320) * 60000
      buyFill = decision
      sellFill = decision + 1000
    }
    addFilledRound(a,31 + j,{ decision, buyFill, sellFill, win:j % 3 !== 0, symbol:j === 319 ? '9988.HK' : '700.HK' })
  }
  return a
}
s.test('S4/boundary overlap: a training-last and holdout-first tie keeps OVERLAP and refuses use despite sufficient data',()=>{
  const a = boundaryOverlapCohort()
  const T = bj('2026-12-07T12:00:00')
  const trainBuy = a.paper.state.orders.find(order => order.id === 'P000699')
  const trainSell = a.paper.state.orders.find(order => order.id === 'P000700')
  const holdoutBuy = a.paper.state.orders.find(order => order.id === 'P000701')
  const holdoutSell = a.paper.state.orders.find(order => order.id === 'P000702')
  assert.equal(trainBuy.symbol,'9988.HK')
  assert.equal(trainSell.symbol,'9988.HK')
  assert.equal(holdoutBuy.symbol,'700.HK')
  assert.equal(holdoutSell.symbol,'700.HK')
  assert.equal(Date.parse(trainBuy.createdAt),bj('2026-12-01T10:00:00'),`fixture: training-last decision`)
  assert.equal(Date.parse(holdoutBuy.createdAt),bj('2026-12-02T10:00:00'),`fixture: holdout-first decision`)
  assert.equal(Date.parse(trainSell.filledAt),T,`fixture: training-last sells at T`)
  assert.equal(Date.parse(holdoutSell.filledAt),T,`fixture: holdout-first sells at T`)
  assert.equal(Date.parse(holdoutBuy.createdAt) <= T,true,`fixture: holdout-first decision is not later than the cutoff`)
  const before = readFileSync(a.file)
  const trial = a.open()
  const ordinary = trial.inspect()
  assert.equal(ordinary.code,'OVERLAP',`same-instant boundary tie must remain OVERLAP, never treat ID order as time order`)
  assert.equal(ordinary.canApply,false,`OVERLAP must not be usable even though the tie order is deterministic`)
  assert.equal(ordinary.canRevert,true,`the previously approved generation still allows a separate rollback preview`)
  assert.equal(ordinary.samples,500,`all 500 rounds are valid and fill the window`)
  assert.equal(ordinary.excluded,0,`both boundary rounds use different symbols, so neither is timing excluded`)
  assert.equal(ordinary.older,0,`30 baseline + 470 new rounds age out none`)
  assert.deepEqual(ordinary.parameters,{ span:0.42, second:0.6, third:0.4 },`current model is unchanged`)
  assert.deepEqual(ordinary.quality,{
    reasons:{ ...ZERO_REASONS }, open:0, training:350, reserved:150, overlaps:1,
    minTraining:20, minFresh:8, symbols:2, decisionDays:5,
  },`data volume, freshness and every other quality check are sufficient; only overlap blocks use`)
  assert.equal('candidate' in ordinary,false,`no candidate may be authorised by a non-fresh holdout`)
  assert.equal('validation' in ordinary,false,`no validation assessment may be shown for the overlapped cohort`)
  assert.deepEqual(ordinary.followUp,{ n:470, before:0.290863, after:0.276767 },`later rounds are still reported without approving use`)
  assert.equal(ordinary.followUpWeeks.weeksWithSamples,2)
  assert.equal(ordinary.followUpWeeks.prior,0)
  const weeks = reportWeeks(ordinary)
  assert.deepEqual(weeks[5],{ monday:'2026-11-30', current:false, phase:'after', n:321,
    decisionDays:3, symbols:2, before:0.290256, after:0.276201 },`the two tied symbols are both in the earlier week`)
  assert.deepEqual(weeks[6],{ monday:'2026-12-07', current:false, phase:'after', n:149,
    decisionDays:1, symbols:1, before:0.292169, after:0.277986 },`later rounds remain distinct from the tied boundary`)
  assert.equal('token' in ordinary,false,`ordinary reads never expose approval`)
  assert.equal(ordinary.generation,1,`reading never advances the generation`)
  const beforePreview = readFileSync(a.file)
  const preview = trial.inspect(true)
  assert.deepEqual(reportFields(preview),reportFields(ordinary),`preview shares the OVERLAP report`)
  assert.equal(typeof preview.token,'string',`the revert preview is still credentialled`)
  assert.ok(preview.token.length > 0)
  assert.equal(preview.canApply,false)
  assert.throws(()=>trial.commit(accept(preview)),{code:'TRIAL_CONFIRM'},`a revert-only token cannot approve apply on OVERLAP`)
  assert.deepEqual(readFileSync(a.file),beforePreview,`refused apply writes nothing`)
  assert.deepEqual(readFileSync(a.file),before,`ordinary and preview reads wrote nothing`)
  assert.equal(a.open().inspect().generation,1,`the trial never advances`)
})
s.test('S5: raw-order changes invalidate an approval without changing the same instance report; restored input cannot revive it',()=>{
  const swapSells = orders => { [orders[61],orders[63]] = [orders[63],orders[61]] }
  for (const change of ['apply','revert']) {
    const a = tieBoundaryCohort({ swapWins:change==='apply' })
    const voteFor = change==='apply' ? accept : rollback
    const rawBeforePreview = structuredClone(a.paper.state.orders)
    const preview = a.inspect(true)
    assert.deepEqual(a.paper.state.orders,rawBeforePreview,`${change}: preview must not rewrite raw paper order`)
    assert.equal(preview.generation,1,`${change}: the prior approval is generation 1`)
    assert.equal(preview.code,change==='apply' ? 'READY' : 'NO_IMPROVEMENT',`${change}: the pending action uses the applicable conclusion`)
    assert.equal(preview.canApply,change==='apply',`${change}: canApply matches the pending action`)
    assert.equal(preview.canRevert,true,`${change}: the prior approval can still be rolled back`)
    assert.equal(typeof preview.token,'string',`${change}: preview issues the one-time credential`)
    assert.equal(a.paper.state.orders[61].side,'Sell',`${change}: first tied raw position is a sell`)
    assert.equal(a.paper.state.orders[63].side,'Sell',`${change}: second tied raw position is a sell`)
    assert.equal(a.paper.state.orders[61].filledAt,a.paper.state.orders[63].filledAt,`${change}: fixture sells tie`)
    const beforeOrderIds = a.paper.state.orders.map(order => order.id)
    const beforeOrders = structuredClone(a.paper.state.orders)
    const beforeDb = dbBytes(a)
    const previewReport = reportFields(preview)
    swapSells(a.paper.state.orders)
    assert.notDeepEqual(a.paper.state.orders.map(order => order.id),beforeOrderIds,`${change}: fixture must change raw filled-order order`)
    const ordinary = a.inspect()
    assert.deepEqual(reportFields(ordinary),previewReport,`${change}: reordered raw input gives the same public report in the same instance`)
    assert.equal('token' in ordinary,false,`${change}: an ordinary read never leaks the credential`)
    assert.equal(ordinary.generation,1,`${change}: a read does not advance generation`)
    assert.deepEqual(dbBytes(a),beforeDb,`${change}: ordinary read does not write trial storage`)
    swapSells(a.paper.state.orders)
    assert.deepEqual(a.paper.state.orders,beforeOrders,`${change}: fixture restores the exact raw order positions`)
    assert.throws(()=>a.commit(voteFor(preview)),{code:'TRIAL_CONFIRM'},`${change}: restoring raw order cannot revive the confirmation invalidated by the same-instance read`)
    assert.deepEqual(dbBytes(a),beforeDb,`${change}: rejected confirmation writes nothing`)
    const after= a.inspect()
    assert.equal(after.generation,1,`${change}: violated confirmation does not advance generation`)
    assert.deepEqual(reportFields(after),previewReport,`${change}: restored report equals the original report`)
    const reopened = a.open()
    assert.equal(reopened.inspect().generation,1,`${change}: reopening keeps the unchanged generation`)
    assert.throws(()=>reopened.commit(voteFor(preview)),{code:'TRIAL_CONFIRM'},`${change}: reopening cannot revive the invalidated approval`)
    assert.deepEqual(dbBytes(a),beforeDb,`${change}: rejected replay after reopen writes nothing`)
    const hidden = tieBoundaryCohort({ swapWins:change==='apply' })
    const hiddenRawBeforePreview = structuredClone(hidden.paper.state.orders)
    const hiddenPreview = hidden.inspect(true)
    assert.deepEqual(hidden.paper.state.orders,hiddenRawBeforePreview,`${change}: hidden-input preview must not rewrite raw paper order`)
    const hiddenReport = reportFields(hiddenPreview)
    const hiddenDb = dbBytes(hidden)
    assert.equal(hidden.paper.state.orders[0].claimedConfidence,0.95,`${change}: fixture starts with an outside-window confidence`)
    hidden.paper.state.orders[0].claimedConfidence = 0.5
    const hiddenRead = hidden.inspect()
    assert.deepEqual(reportFields(hiddenRead),hiddenReport,`${change}: changing an outside-window order confidence leaves the report equal`)
    assert.equal('token' in hiddenRead,false,`${change}: hidden-input ordinary read exposes no credential`)
    assert.equal(hiddenRead.generation,1,`${change}: hidden-input ordinary read does not advance generation`)
    assert.deepEqual(dbBytes(hidden),hiddenDb,`${change}: hidden-input ordinary read writes nothing`)
    hidden.paper.state.orders[0].claimedConfidence = 0.95
    assert.throws(()=>hidden.commit(voteFor(hiddenPreview)),{code:'TRIAL_CONFIRM'},`${change}: restoring an outside-window input cannot revive its invalidated confirmation`)
    assert.deepEqual(dbBytes(hidden),hiddenDb,`${change}: hidden-input rejected confirmation writes nothing`)
    assert.equal(hidden.inspect().generation,1,`${change}: hidden-input rejection does not advance generation`)
  }
  for (const change of ['apply','revert']) {
    const a = tieBoundaryCohort({ swapWins:change==='apply' })
    const voteFor = change==='apply' ? accept : rollback
    const rawBeforePreview = structuredClone(a.paper.state.orders)
    const preview = a.inspect(true)
    assert.deepEqual(a.paper.state.orders,rawBeforePreview,`${change}: direct preview must not rewrite raw paper order`)
    const vote = voteFor(preview)
    const beforeOrders = structuredClone(a.paper.state.orders)
    const beforeDb = dbBytes(a)
    swapSells(a.paper.state.orders)
    assert.throws(()=>a.commit(vote),{code:'TRIAL_CHANGED'},`${change}: a direct submit after a raw-order change is TRIAL_CHANGED`)
    assert.deepEqual(dbBytes(a),beforeDb,`${change}: a changed first submit writes nothing`)
    assert.equal(a.open().inspect().generation,1,`${change}: a changed first submit does not advance generation`)
    swapSells(a.paper.state.orders)
    assert.deepEqual(a.paper.state.orders,beforeOrders,`${change}: fixture restores the bound raw order`)
    assert.throws(()=>a.commit(vote),{code:'TRIAL_CONFIRM'},`${change}: restoring the raw order cannot revive the consumed approval`)
    assert.deepEqual(dbBytes(a),beforeDb,`${change}: replay after restore writes nothing`)
    const reopened = a.open()
    assert.equal(reopened.inspect().generation,1,`${change}: generation stays 1 after both refusals and reopen`)
    assert.throws(()=>reopened.commit(vote),{code:'TRIAL_CONFIRM'},`${change}: reopen does not revive a directly consumed approval`)
    assert.deepEqual(dbBytes(a),beforeDb,`${change}: rejected replay after reopen writes nothing`)
  }
})

// review-paper-sample-coverage: expected retained-cohort distribution. Every
// count is hand-derived from the fixture below; the helper only lays out the
// eight fixed Beijing Monday rows and the earlier-than-window bucket.
const COVERAGE_ZERO = Object.freeze({ n:0, training:0, reserved:0, overlaps:0 })
function coverageFor(mondays = F1_MONDAYS, { rows = {}, prior = {} } = {}) {
  const weeks = mondays.map((monday, i) => ({
    monday, current:i === mondays.length - 1, ...COVERAGE_ZERO, ...(rows[i] ?? {}),
  }))
  return { weeks, prior:{ ...COVERAGE_ZERO, ...prior }, weeksWithSamples:weeks.filter(week => week.n > 0).length }
}
function assertCoverageTotals(view) {
  const { weeks, prior } = view.sampleCoverage
  assert.deepEqual({
    n:weeks.reduce((sum,week) => sum + week.n,prior.n),
    training:weeks.reduce((sum,week) => sum + week.training,prior.training),
    reserved:weeks.reduce((sum,week) => sum + week.reserved,prior.reserved),
    overlaps:weeks.reduce((sum,week) => sum + week.overlaps,prior.overlaps),
  },{
    n:view.samples, training:view.quality.training, reserved:view.quality.reserved, overlaps:view.quality.overlaps,
  },'displayed weeks plus prior must conserve retained samples and all three pre-split bins')
}
function legacyReport(view) {
  const { sampleCoverage, ...legacy } = view
  return legacy
}
s.test('V1: initial reads at 0/1/28/29 keep legacy numbers and expose only retained pre-split buckets',()=>{
  const cases = [
    { n:0, training:0, reserved:0, code:'NOT_ENOUGH_SAMPLES', canApply:false },
    { n:1, training:0, reserved:1, code:'NOT_ENOUGH_SAMPLES', canApply:false },
    { n:28, training:19, reserved:9, code:'NOT_ENOUGH_SAMPLES', canApply:false },
    { n:29, training:20, reserved:9, code:'READY', canApply:true },
  ]
  for (const { n, training, reserved, code, canApply } of cases) {
    const a = setup(n)
    a.env.time = bj('2026-12-18T14:20:00')
    const view = a.inspect()
    assert.equal(view.generation,0)
    assert.equal(view.samples,n,`${n} retained valid rounds`)
    assert.equal(view.excluded,0)
    assert.equal(view.older,0)
    assert.equal(view.code,code)
    assert.equal(view.canApply,canApply)
    assert.deepEqual(view.quality,{
      reasons:{ timing:0, structure:0, confidence:0, evidence:0, unverified:0, mismatch:0, flat:0 },
      open:0, training, reserved, overlaps:0, minTraining:20, minFresh:8,
      symbols:n === 0 ? 0 : 1, decisionDays:n === 0 ? 0 : 1,
    },`${n}: the old quality split is unchanged`)
    assert.equal('followUp' in view,false,'generation zero has no changed-model follow-up')
    assert.equal('followUpWeeks' in view,false,'generation zero has no changed-model weekly report')
    assert.equal(view.token,undefined)
    assert.equal(existsSync(a.file),false,'an initial read must not create trial storage')
    // All default rounds were decided in January 2025, before the displayed
    // window, so every retained row belongs to `prior`, including training rows.
    assert.deepEqual(view.sampleCoverage,coverageFor(F1_MONDAYS,{
      prior:{ n, training, reserved, overlaps:0 },
    }),`${n}: initial coverage exists without trial history and counts only prior`)
  }
})
s.test('V1: three 15+15 cohorts keep READY 21/9 and the same legacy report while decision weeks differ',()=>{
  const firstDays = ['2026-12-14','2026-12-07','2026-10-25']
  const expectedRows = [
    { 7:{ n:30, training:21, reserved:9, overlaps:0 } },
    { 6:{ n:15, training:15, reserved:0, overlaps:0 }, 7:{ n:15, training:6, reserved:9, overlaps:0 } },
    { 7:{ n:15, training:6, reserved:9, overlaps:0 } },
  ]
  const expectedPrior = [
    {},
    {},
    { n:15, training:15, reserved:0, overlaps:0 },
  ]
  const secondDay = bj('2026-12-15T09:30:00')
  const views = firstDays.map((day, group) => {
    const a = setup(0)
    a.env.time = bj('2026-12-18T14:20:00')
    // Batch one closes first on its decision day; batch two follows the next
    // day. Each batch uses the global round number as its minute offset.
    for (let i = 0; i < 30; i++) {
      const at = (i < 15 ? bj(`${day}T09:30:00`) : secondDay) + i * 60000
      addFilledRound(a,31 + i,{ decision:at, buyFill:at, sellFill:at + 1000 })
    }
    const view = a.inspect()
    assert.equal(view.samples,30)
    assert.equal(view.excluded,0)
    assert.equal(view.older,0)
    assert.equal(view.code,'READY',`group ${group}: candidate remains ready`)
    assert.equal(view.canApply,true)
    assert.equal(view.quality.training,21)
    assert.equal(view.quality.reserved,9)
    assert.equal(view.quality.overlaps,0)
    assert.equal(view.quality.symbols,1)
    assert.equal(view.quality.decisionDays,2)
    assert.deepEqual(view.validation,{ n:9, before:0.860256, after:0.808201 },
      `group ${group}: validation errors come from the same nine synthetic losing rounds`)
    assert.equal('followUp' in view,false)
    assert.equal('followUpWeeks' in view,false)
    assert.deepEqual(view.sampleCoverage,coverageFor(F1_MONDAYS,{
      rows:expectedRows[group], prior:expectedPrior[group],
    }),`group ${group}: buckets follow Buy creation week, not end order`)
    return view
  })
  // Moving the same 15 early decisions before the displayed window changes
  // only the new field; the complete previous report stays identical.
  assert.deepEqual(legacyReport(views[0]),legacyReport(views[1]),'current/current and lastweek/current share every old field')
  assert.deepEqual(legacyReport(views[1]),legacyReport(views[2]),'lastweek/current and early/current share every old field')
})
s.test('V1: one prior and one current-week round have the same legacy report but different coverage',()=>{
  const build = day => {
    const a = setup(0)
    a.env.time = bj('2026-12-18T14:20:00')
    addRound(a,31,{ at:`${day}T09:30:00` })
    return a.inspect()
  }
  const beforeWindow = build('2026-10-25')
  const thisWeek = build('2026-12-14')
  for (const view of [beforeWindow,thisWeek]) {
    assert.equal(view.generation,0)
    assert.equal(view.samples,1)
    assert.equal(view.excluded,0)
    assert.equal(view.older,0)
    assert.equal(view.code,'NOT_ENOUGH_SAMPLES')
    assert.equal(view.canApply,false)
    assert.equal(view.quality.training,0)
    assert.equal(view.quality.reserved,1)
    assert.equal(view.quality.overlaps,0)
    assert.equal(view.quality.decisionDays,1)
    assert.equal('followUp' in view,false)
    assert.equal('followUpWeeks' in view,false)
  }
  assert.deepEqual(legacyReport(beforeWindow),legacyReport(thisWeek),
    'the previous public report could not distinguish an early decision from a current-week one')
  assert.deepEqual(beforeWindow.sampleCoverage,coverageFor(F1_MONDAYS,{
    prior:{ n:1, training:0, reserved:1, overlaps:0 },
  }),'October 25 is the Sunday before the first displayed Monday and is prior')
  assert.deepEqual(thisWeek.sampleCoverage,coverageFor(F1_MONDAYS,{
    rows:{ 7:{ n:1, training:0, reserved:1, overlaps:0 } },
  }),'December 14 is the current Beijing week')
})
s.test('V1: unverifiable ledgers withhold coverage and recovery recomputes without reviving approval',()=>{
  const cases = [
    ['unparseable buy creation time', a => { a.paper.state.orders[0].createdAt = 'not-a-date' }],
    ['cash mismatch', a => { a.paper.state.cash.HKD += 1 }],
  ]
  for (const [label, damage] of cases) {
    const a = setup()
    a.env.time = bj('2026-12-18T14:20:00')
    const saved = structuredClone(a.paper.state)
    const preview = a.inspect(true)
    assert.equal(preview.code,'READY',`${label}: fixture starts verifiable`)
    assert.equal(preview.generation,0)
    assert.ok(preview.token)
    damage(a)
    const broken = a.inspect()
    assert.equal(broken.code,'LEDGER',`${label}: unverifiable ledger fails closed`)
    assert.equal(broken.samples,null)
    assert.equal(broken.excluded,null)
    assert.equal(broken.older,null)
    assert.equal(broken.canApply,false)
    assert.equal(broken.generation,0)
    for (const key of ['quality','validation','followUp','followUpWeeks','sampleCoverage','token'])
      assert.equal(key in broken,false,`${label}: no stale ${key} while data cannot be verified`)
    // Restoring the exact previous raw data makes the ordinary report equal
    // the prior public report, but cannot revive the already invalidated vote.
    a.paper.state = structuredClone(saved)
    const recovered = a.inspect()
    const { token, expiresAt, ...oldPreviewReport } = preview
    assert.deepEqual(recovered,oldPreviewReport,`${label}: recovery recomputes the complete current report`)
    assert.deepEqual(recovered.sampleCoverage,coverageFor(F1_MONDAYS,{
      prior:{ n:30, training:21, reserved:9, overlaps:0 },
    }),`${label}: recovery restores hand-counted coverage`)
    assert.throws(()=>a.commit(accept(preview)),{ code:'TRIAL_CONFIRM' },
      `${label}: the pre-damage confirmation stays dead after recovery`)
    assert.equal(a.open().inspect().generation,0,`${label}: rejected confirmation changes nothing`)
  }
})
s.test('V2: Beijing week boundaries, a delayed sell, offset-independent input and winter rollover',()=>{
  const a = setup(0)
  a.env.time = bj('2026-12-18T14:20:00')
  // October 25 23:59:59.999 Beijing is prior even though both fills happen on
  // Monday October 26. The next decision at Monday 00:00 opens the first row.
  addTimedRound(a,31,{ decision:'2026-10-25T23:59:59.999', buyFill:'2026-10-26T09:30:00.000', sellFill:'2026-10-26T09:31:00.000', symbol:'1.HK' })
  addTimedRound(a,32,{ decision:'2026-10-26T00:00:00.000', buyFill:'2026-10-26T09:32:00.000', sellFill:'2026-10-26T09:33:00.000', symbol:'2.HK' })
  // A decision at the start of the November 2 week leaves the displayed window
  // when the read advances to January 8, 2027.
  addTimedRound(a,33,{ decision:'2026-11-02T00:00:00.000', buyFill:'2026-11-02T09:30:00.000', sellFill:'2026-11-02T09:31:00.000', symbol:'3.HK' })
  // One millisecond before the Beijing Monday boundary is still last week,
  // although both fills and the sell creation are in the new week.
  addTimedRound(a,34,{ decision:'2026-12-13T23:59:59.999', buyFill:'2026-12-14T09:30:00.000', sellFill:'2026-12-14T09:31:00.000', symbol:'4.HK' })
  addTimedRound(a,35,{ decision:'2026-12-14T00:00:00.000', buyFill:'2026-12-14T09:32:00.000', sellFill:'2026-12-14T09:33:00.000', symbol:'5.HK' })
  // This first-window-week buy is still open at the first read.
  addOpen(a,'2026-10-29T09:30:00.000','6.HK')
  const openView = a.inspect()
  assert.equal(openView.samples,5,'the open buy is not a complete retained sample yet')
  assert.equal(openView.excluded,0)
  assert.equal(openView.older,0)
  assert.equal(openView.quality.open,1)
  assert.equal(openView.quality.training,3)
  assert.equal(openView.quality.reserved,2)
  assert.equal(openView.quality.overlaps,0)
  assert.equal(openView.quality.symbols,5)
  assert.equal(openView.quality.decisionDays,5)
  assert.equal(openView.code,'NOT_ENOUGH_SAMPLES')
  assert.equal(openView.canApply,false)
  assert.equal('followUp' in openView,false)
  assert.deepEqual(openView.sampleCoverage,coverageFor(F1_MONDAYS,{
    rows:{
      0:{ n:1, training:1 },
      1:{ n:1, training:1 },
      6:{ n:1, training:0, reserved:1 },
      7:{ n:1, training:0, reserved:1 },
    },
    prior:{ n:1, training:1 },
  }),'while open, the first displayed week shows only its already-closed Monday round')
  // Close the old decision on this Friday afternoon. The sell has to be
  // attributed to October 29, the week of the original Buy creation.
  const closedAt = bj('2026-12-18T14:25:00.000')
  const closedTime = new Date(closedAt).toISOString()
  a.paper.state.orders.push({
    id:`P${String(++a.paper.state.seq).padStart(6,'0')}`,
    symbol:'6.HK', currency:'HKD', mode:'paper', book:'paper', status:'Filled',
    createdAt:closedTime, filledAt:closedTime, side:'Sell', quantity:1, filledQuantity:1,
    avgFillPrice:99, fees:{ total:1 }, notional:99, claimedConfidence:0.95,
    evidenceSnapshot:[{ tier:'filing', freshness:1, site:'PRIVATE', direction:'bullish', verified:true }],
    realizedPnl:-3, note:'PRIVATE late close',
  })
  a.paper.state.cash.HKD += 98
  delete a.paper.state.positions['6.HK']
  a.env.time = bj('2026-12-18T14:26:00.000')
  const closed = a.inspect()
  assert.equal(closed.samples,6,'the verified late sell adds the original decision to the retained cohort')
  assert.equal(closed.excluded,0)
  assert.equal(closed.older,0)
  assert.equal(closed.quality.open,0)
  assert.equal(closed.quality.training,4)
  assert.equal(closed.quality.reserved,2)
  assert.equal(closed.quality.overlaps,2,'the late-closed old decision and December 14 are both in the reserved slice with opened <= cutoff')
  assert.equal(closed.quality.symbols,6)
  assert.equal(closed.quality.decisionDays,6)
  assert.equal(closed.code,'NOT_ENOUGH_SAMPLES')
  assert.equal(closed.canApply,false)
  assert.equal('followUp' in closed,false)
  const decemberCoverage = coverageFor(F1_MONDAYS,{
    rows:{
      0:{ n:2, training:1, reserved:1, overlaps:1 },
      1:{ n:1, training:1 },
      6:{ n:1, training:1 },
      7:{ n:1, training:0, reserved:1, overlaps:1 },
    },
    prior:{ n:1, training:1 },
  })
  assert.deepEqual(closed.sampleCoverage,decemberCoverage,
    'the late sale lands in October 26 week, not the December 14 sell week')
  // Equivalent offset text and reversing the raw order must not move a week.
  const rawOrders = structuredClone(a.paper.state.orders)
  const lateBuy = a.paper.state.orders.find(order => order.symbol === '6.HK' && order.side === 'Buy')
  assert.ok(lateBuy)
  lateBuy.createdAt = '2026-10-29T09:30:00.000+08:00'
  a.paper.state.orders.reverse()
  const represented = a.inspect()
  assert.deepEqual(represented.sampleCoverage,decemberCoverage,
    'same instant in +08:00 and reversed raw input order keep every week')
  a.paper.state.orders = rawOrders
  assert.deepEqual(a.inspect().sampleCoverage,decemberCoverage,'restoring the raw order restores the same report')
  // January 8, 2027: the fixed eight rows cross the year boundary, the
  // November 2 decision has rolled into prior, and the ledger did not change.
  const winterMondays = ['2026-11-16','2026-11-23','2026-11-30','2026-12-07','2026-12-14','2026-12-21','2026-12-28','2027-01-04']
  a.env.time = bj('2027-01-08T12:00:00.000')
  const rolled = a.inspect()
  for (const key of ['samples','excluded','older','quality','code','canApply','canRevert','validation','candidate','parameters','token'])
    assert.deepEqual(rolled[key],closed[key],`rollover without ledger change keeps ${key}`)
  assert.deepEqual(legacyReport(rolled),legacyReport(closed),'only the new coverage may change when the week rolls over')
  assert.deepEqual(rolled.sampleCoverage,coverageFor(winterMondays,{
    rows:{
      3:{ n:1, training:1 },
      4:{ n:1, training:0, reserved:1, overlaps:1 },
    },
    prior:{ n:4, training:3, reserved:1, overlaps:1 },
  }),'fixed cross-year rows move October 26, November 2, the late close and the prior Sunday into prior')
  // A new late-December decision in the winter window shows the 2026/2027
  // labels together without changing the already computed global split rules.
  addRound(a,36,{ at:'2026-12-29T10:00:00.000', symbol:'7.HK' })
  const winter = a.inspect()
  assert.equal(winter.samples,7)
  assert.equal(winter.excluded,0)
  assert.equal(winter.older,0)
  assert.equal(winter.quality.training,4)
  assert.equal(winter.quality.reserved,3)
  assert.equal(winter.quality.overlaps,2)
  assert.equal(winter.quality.symbols,7)
  assert.equal(winter.quality.decisionDays,7)
  assert.equal(winter.code,'NOT_ENOUGH_SAMPLES')
  assert.equal(winter.canApply,false)
  assert.deepEqual(winter.sampleCoverage,coverageFor(winterMondays,{
    rows:{
      3:{ n:1, training:1 },
      4:{ n:1, training:0, reserved:1, overlaps:1 },
      6:{ n:1, training:0, reserved:1, overlaps:0 },
    },
    prior:{ n:4, training:3, reserved:1, overlaps:1 },
  }),'December 29 falls in the 2026-12-28 row; the 2027-01-04 row stays an empty current week')
})

s.test('V3: ten rounds with the eighth close decided in an earlier week split 7/3 and keep 1/0/1/1 plus 9/7/2/0',()=>{
  const a = setup(0)
  a.env.time = bj('2026-12-18T14:20:00.000')
  const base = bj('2026-12-14T09:30:00.000')
  // Seven current-week closes, then the eighth round closes late even though
  // its decision week is almost two months old and it is held on another symbol.
  for (let i = 0; i < 7; i++) {
    addFilledRound(a,31 + i,{ decision:base + i * 60000, buyFill:base + i * 60000, sellFill:base + i * 60000 + 1000 })
  }
  const earlyBuy = bj('2026-10-26T10:00:00.000')
  addFilledRound(a,38,{ decision:earlyBuy, buyFill:earlyBuy, sellFill:bj('2026-12-15T09:00:00.000'), symbol:'1.HK' })
  addFilledRound(a,39,{ decision:bj('2026-12-15T09:01:00.000'), buyFill:bj('2026-12-15T09:01:00.000'), sellFill:bj('2026-12-15T09:01:01.000') })
  addFilledRound(a,40,{ decision:bj('2026-12-15T09:02:00.000'), buyFill:bj('2026-12-15T09:02:00.000'), sellFill:bj('2026-12-15T09:02:01.000') })
  const view = a.inspect()
  assert.equal(view.generation,0)
  assert.equal(view.samples,10)
  assert.equal(view.excluded,0)
  assert.equal(view.older,0)
  assert.deepEqual(view.quality,{
    reasons:{ timing:0, structure:0, confidence:0, evidence:0, unverified:0, mismatch:0, flat:0 },
    open:0, training:7, reserved:3, overlaps:1, minTraining:20, minFresh:8, symbols:2, decisionDays:3,
  },'the eighth sorted close is a reserved round, while the first seven closes form training')
  assert.equal(view.code,'NOT_ENOUGH_SAMPLES')
  assert.equal(view.canApply,false)
  assert.equal('followUp' in view,false)
  assert.equal('token' in view,false)
  assert.deepEqual(view.sampleCoverage,coverageFor(F1_MONDAYS,{
    rows:{
      0:{ n:1, training:0, reserved:1, overlaps:1 },
      7:{ n:9, training:7, reserved:2, overlaps:0 },
    },
  }),'the early decision is one held-out overlap in its own week; nine current-week rounds keep 7/2')
  assertCoverageTotals(view)
})

s.test('V3: split-cutoff equality overlaps while one millisecond later does not',()=>{
  const a = setup(0)
  a.env.time = bj('2026-12-18T14:20:00.000')
  const base = bj('2026-12-14T09:00:00.000')
  for (let i = 0; i < 21; i++) {
    addFilledRound(a,31 + i,{ decision:base + i * 60000, buyFill:base + i * 60000, sellFill:base + i * 60000 + 1000 })
  }
  // The 350/150 analogue at 30 samples is 21/9. The training-last close is
  // T; the first held-out round opens exactly at T, the next at T-1 ms and
  // the third at T+1 ms. Separate symbols keep each cycle independently valid.
  const T = base + 20 * 60000 + 1000
  addFilledRound(a,52,{ decision:T, buyFill:T, sellFill:T + 60000, symbol:'A.HK' })
  addFilledRound(a,53,{ decision:T - 1, buyFill:T - 1, sellFill:T + 120000, symbol:'B.HK' })
  addFilledRound(a,54,{ decision:T + 1, buyFill:T + 1, sellFill:T + 180000, symbol:'C.HK' })
  for (let i = 24; i < 30; i++) {
    addFilledRound(a,31 + i,{ decision:base + i * 60000, buyFill:base + i * 60000, sellFill:base + i * 60000 + 1000 })
  }
  const view = a.inspect()
  assert.equal(view.samples,30)
  assert.equal(view.excluded,0)
  assert.equal(view.older,0)
  assert.equal(view.quality.training,21)
  assert.equal(view.quality.reserved,9)
  assert.equal(view.quality.overlaps,2,'equality and the earlier opening overlap; only T+1 ms is fresh')
  assert.equal(view.quality.symbols,4)
  assert.equal(view.quality.decisionDays,1)
  assert.equal(view.code,'OVERLAP','sufficient volume still refuses use when two held-out openings are at or before the split cutoff')
  assert.equal(view.canApply,false)
  assert.deepEqual(view.sampleCoverage,coverageFor(F1_MONDAYS,{
    rows:{ 7:{ n:30, training:21, reserved:9, overlaps:2 } },
  }),'the whole cohort is in one displayed week and its overlap count is exactly the two at-or-before T')
})

s.test('V3: apply, rollback and a new post-rollback round preserve bins while validity overlap follows the current tip',()=>{
  const a = setup()
  const applyMondays = ['2026-10-05','2026-10-12','2026-10-19','2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23']
  const trialMondays = ['2026-10-12','2026-10-19','2026-10-26','2026-11-02','2026-11-09','2026-11-16','2026-11-23','2026-11-30']
  a.env.time = bj('2026-11-29T12:00:00.000')
  const applied = a.inspect(true)
  assert.equal(applied.generation,0)
  assert.equal(applied.code,'READY')
  assert.equal(a.commit(accept(applied)).generation,1)
  const afterApply = a.open().inspect()
  assert.equal(afterApply.samples,30)
  assert.equal(afterApply.quality.training,21)
  assert.equal(afterApply.quality.reserved,9)
  assert.equal(afterApply.quality.overlaps,9,'all nine old holdout samples opened before the change time')
  // Sunday November 29 still belongs to the week beginning November 23, so
  // the displayed eight rows end on November 23, not on December 14.
  assert.deepEqual(afterApply.sampleCoverage,coverageFor(applyMondays,{
    prior:{ n:30, training:21, reserved:9, overlaps:9 },
  }),'the Sunday-afternoon read displays October 5 through November 23; all 30 old samples are prior and kept their bins')
  addRound(a,31,{ at:'2026-11-30T10:00:00.000' })
  a.env.time = bj('2026-12-03T15:00:00.000')
  const afterNew = a.open().inspect()
  assert.equal(afterNew.generation,1)
  assert.equal(afterNew.samples,31)
  assert.equal(afterNew.excluded,0)
  assert.equal(afterNew.older,0)
  assert.equal(afterNew.quality.training,21)
  assert.equal(afterNew.quality.reserved,10)
  assert.equal(afterNew.quality.overlaps,9)
  assert.equal(afterNew.code,'HOLDOUT_EXHAUSTED')
  assert.equal(afterNew.canApply,false)
  assert.equal(afterNew.canRevert,true)
  assert.deepEqual(afterNew.followUp,{ n:1, before:0.860256, after:0.808201 })
  assert.deepEqual(afterNew.sampleCoverage,coverageFor(trialMondays,{
    rows:{ 7:{ n:1, training:0, reserved:1, overlaps:0 } },
    prior:{ n:30, training:21, reserved:9, overlaps:9 },
  }),'the newly decided round belongs to the current change week, while old rounds count as prior')
  const beforeRollback = a.inspect(true)
  assert.equal(a.commit(rollback(beforeRollback)).generation,2)
  const rolledBack = a.open().inspect()
  assert.equal(rolledBack.generation,2)
  assert.equal(rolledBack.samples,31)
  assert.equal(rolledBack.excluded,0)
  assert.equal(rolledBack.older,0)
  assert.equal(rolledBack.quality.training,21)
  assert.equal(rolledBack.quality.reserved,10)
  assert.equal(rolledBack.quality.overlaps,10,'after rollback both old reserved bins and the new reserved round opened before the rollback tip')
  assert.equal(rolledBack.code,'HOLDOUT_EXHAUSTED')
  assert.equal(rolledBack.canApply,false)
  assert.equal(rolledBack.canRevert,false)
  assert.deepEqual(rolledBack.followUp,{ n:0, before:null, after:null })
  assert.deepEqual(rolledBack.sampleCoverage,coverageFor(trialMondays,{
    rows:{ 7:{ n:1, training:0, reserved:1, overlaps:1 } },
    prior:{ n:30, training:21, reserved:9, overlaps:9 },
  }),'rollback keeps every retained round and its training/reserved bin, only adding the new held-out overlap')
  // A round decided after the rollback read advances the global split from
  // 21/10 to 22/10. The new round opens after the rollback tip, so it is the
  // one reserved sample that does not overlap; the prior reserved bin shrinks
  // from nine to eight and remains overlapped.
  addRound(a,32,{ at:'2026-12-04T10:00:00.000' })
  a.env.time = bj('2026-12-04T15:00:00.000')
  const afterPostRollback = a.open().inspect()
  assert.equal(afterPostRollback.generation,2)
  assert.equal(afterPostRollback.samples,32)
  assert.equal(afterPostRollback.excluded,0)
  assert.equal(afterPostRollback.older,0)
  assert.equal(afterPostRollback.quality.training,22)
  assert.equal(afterPostRollback.quality.reserved,10)
  assert.equal(afterPostRollback.quality.overlaps,9)
  assert.equal(afterPostRollback.code,'HOLDOUT_EXHAUSTED')
  assert.equal(afterPostRollback.canApply,false)
  assert.equal(afterPostRollback.canRevert,false)
  assert.deepEqual(afterPostRollback.followUp,{ n:1, before:0.808201, after:0.860256 })
  assert.deepEqual(afterPostRollback.sampleCoverage,coverageFor(trialMondays,{
    rows:{ 7:{ n:2, training:0, reserved:2, overlaps:1 } },
    prior:{ n:30, training:22, reserved:8, overlaps:8 },
  }),'the December 4 decision joins the November 30 week; only that new row gains one fresh reserved sample')
  assertCoverageTotals(afterPostRollback)
})

s.test('V3: ninety concentrated current-week rounds keep the legacy global 62/28 split and one coverage row',()=>{
  const a = setup(0)
  a.env.time = bj('2026-12-18T14:20:00.000')
  const base = bj('2026-12-14T09:00:00.000')
  for (let i = 0; i < 90; i++) {
    addFilledRound(a,31 + i,{ decision:base + i * 60000, buyFill:base + i * 60000, sellFill:base + i * 60000 + 1000 })
  }
  const view = a.inspect()
  assert.equal(view.samples,90)
  assert.equal(view.excluded,0)
  assert.equal(view.older,0)
  assert.deepEqual(view.quality,{
    reasons:{ timing:0, structure:0, confidence:0, evidence:0, unverified:0, mismatch:0, flat:0 },
    open:0, training:62, reserved:28, overlaps:0, minTraining:20, minFresh:8, symbols:1, decisionDays:1,
  },'Math.floor(90 * 0.7) is 62, not 63; coverage must not introduce a rounding adjustment')
  assert.equal(view.code,'READY')
  assert.equal(view.canApply,true)
  assert.deepEqual(view.sampleCoverage,coverageFor(F1_MONDAYS,{
    rows:{ 7:{ n:90, training:62, reserved:28, overlaps:0 } },
  }),'all 90 retained rounds sit in one current row with the same 62/28 bins')
})

s.test('V4: retained 500 are one prior plus 499 current, while two older, two excluded and one open stay outside bins',()=>{
  const a = setup(0)
  a.env.time = bj('2026-12-18T14:20:00.000')
  // Two October 19 closes are the earliest valid rounds and age out of the
  // 500-sample window. The October 20 close is still valid history but its
  // week predates the eight displayed weeks, so it belongs to prior.
  addRound(a,31,{ at:'2026-10-19T09:00:00.000' })
  addRound(a,32,{ at:'2026-10-19T09:01:00.000' })
  addRound(a,33,{ at:'2026-10-20T09:00:00.000' })
  const base = bj('2026-12-14T09:00:00.000')
  for (let i = 0; i < 499; i++) {
    addRound(a,34 + i,{ at:new Date(base + i * 2000 + 28800000).toISOString().slice(0,23) })
  }
  // These completed trades fail different checks and therefore never enter
  // samples/older. The unfinished round is counted as open only.
  addFilledRound(a,533,{ decision:base + 499 * 2000, buyFill:base + 499 * 2000, sellFill:base + 499 * 2000 + 1000, unverified:true })
  addFilledRound(a,534,{ decision:base + 500 * 2000, buyFill:base + 500 * 2000, sellFill:base + 500 * 2000 + 1000, flat:true })
  addOpen(a,'2026-12-14T09:16:42.000','OPEN.HK')
  const view = a.inspect()
  assert.equal(view.generation,0)
  assert.equal(view.samples,500)
  assert.equal(view.excluded,2,'one unverified and one flat completed round are excluded')
  assert.equal(view.older,2,'only valid rounds that fell before the retained 500 count as older')
  assert.deepEqual(view.quality,{
    reasons:{ timing:0, structure:0, confidence:0, evidence:0, unverified:1, mismatch:0, flat:1 },
    open:1, training:350, reserved:150, overlaps:0, minTraining:20, minFresh:8, symbols:1, decisionDays:2,
  },'the global split uses the 500 retained valid rounds, not older, excluded or open entries')
  assert.equal(view.code,'READY')
  assert.equal(view.canApply,true)
  assert.equal('followUp' in view,false)
  assert.deepEqual(view.sampleCoverage,coverageFor(F1_MONDAYS,{
    rows:{ 7:{ n:499, training:349, reserved:150, overlaps:0 } },
    prior:{ n:1, training:1, reserved:0, overlaps:0 },
  }),'the retained window is one prior training round plus 499 current rounds: 349 training and 150 reserved')
  assertCoverageTotals(view)
})

s.test('V4: a same-tick training/holdout tie keeps its single overlap and bins all 500 rounds once',()=>{
  const a = boundaryOverlapCohort()
  const view = a.inspect()
  assert.equal(view.generation,1)
  assert.equal(view.samples,500)
  assert.equal(view.excluded,0)
  assert.equal(view.older,0)
  assert.equal(view.quality.training,350)
  assert.equal(view.quality.reserved,150)
  assert.equal(view.quality.overlaps,1,'the first held-out round opened before the tied training-last close')
  assert.equal(view.code,'OVERLAP')
  assert.equal(view.canApply,false)
  assert.equal(view.canRevert,true)
  assert.deepEqual(view.sampleCoverage,coverageFor(F1_MONDAYS,{
    rows:{
      5:{ n:321, training:320, reserved:1, overlaps:1 },
      6:{ n:149, training:0, reserved:149, overlaps:0 },
    },
    prior:{ n:30, training:30, reserved:0, overlaps:0 },
  }),'the tie crosses the 350/150 global split; week bins follow creation weeks while membership follows the global cutoff')
  assertCoverageTotals(view)
})

s.test('V4: three equal-close buys at the 500 retention edge keep only the highest sell ID and ignore raw sell order',()=>{
  const a = setup(0)
  a.env.time = bj('2026-12-18T14:20:00.000')
  const T = bj('2026-12-14T08:00:00.000')
  const buys = [
    ['1.HK',bj('2026-10-26T10:00:00.000')],
    ['2.HK',bj('2026-11-02T10:00:00.000')],
    ['3.HK',bj('2026-11-09T10:00:00.000')],
  ]
  // All three sell at the same instant, so the ascending full sell-order ID
  // chooses the retained third round; its decision week is November 9.
  for (let k = 0; k < 3; k++) {
    addFilledRound(a,31 + k,{ decision:buys[k][1], buyFill:buys[k][1], sellFill:T, symbol:buys[k][0] })
  }
  const base = bj('2026-12-14T09:00:00.000')
  for (let i = 0; i < 499; i++) {
    addRound(a,34 + i,{ at:new Date(base + i * 2000 + 28800000).toISOString().slice(0,23) })
  }
  const fixtureOrders = a.paper.state.orders
  const tiedSells = fixtureOrders.filter(order => order.side === 'Sell' && Date.parse(order.filledAt) === T)
  const originalSellIds = fixtureOrders.filter(order => order.side === 'Sell').map(order => order.id)
  assert.deepEqual(tiedSells.map(order => order.symbol),['1.HK','2.HK','3.HK'])
  assert.deepEqual(tiedSells.map(order => order.id),['P000002','P000004','P000006'])
  const view = a.open().inspect()
  assert.equal(view.samples,500)
  assert.equal(view.excluded,0)
  assert.equal(view.older,2,'the two low-ID tied closes are dropped together')
  assert.deepEqual(view.quality,{
    reasons:{ timing:0, structure:0, confidence:0, evidence:0, unverified:0, mismatch:0, flat:0 },
    open:0, training:350, reserved:150, overlaps:0, minTraining:20, minFresh:8, symbols:2, decisionDays:2,
  })
  assert.equal(view.code,'READY')
  assert.equal(view.canApply,true)
  assert.deepEqual(view.sampleCoverage,coverageFor(F1_MONDAYS,{
    rows:{
      2:{ n:1, training:1, reserved:0, overlaps:0 },
      7:{ n:499, training:349, reserved:150, overlaps:0 },
    },
  }),'only the November 9 tied round remains; the October 26 and November 2 ones are older, not prior or empty-week samples')
  assert.equal(view.sampleCoverage.weeksWithSamples,2)
  assert.equal(view.sampleCoverage.prior.n,0)
  // Change only the raw order of the sell orders. Sorting by close time then
  // full sell ID must retain the same round, bins, conclusion and approval.
  const sells = a.paper.state.orders.filter(order => order.side === 'Sell').reverse()
  let sellIndex = 0
  for (let i = 0; i < a.paper.state.orders.length; i++) {
    if (a.paper.state.orders[i].side === 'Sell') a.paper.state.orders[i] = sells[sellIndex++]
  }
  assert.notDeepEqual(a.paper.state.orders.filter(order => order.side === 'Sell').map(order => order.id),originalSellIds)
  const afterRawSwap = a.open().inspect()
  assert.deepEqual(afterRawSwap,view,'reordering only raw sells cannot change retained tied selection, coverage or readiness')
})

s.test('V2/date range: 9999-12-27 is a usable four-digit Beijing Monday, while the next week refuses TRIAL_CHANGED before creating the trial store',()=>{
  const a = setup()
  assert.equal(existsSync(a.file),false,'fixture: the trial store does not exist before its first write')
  const lateMondays = ['9999-11-08','9999-11-15','9999-11-22','9999-11-29','9999-12-06','9999-12-13','9999-12-20','9999-12-27']
  const noon = bj('9999-12-27T12:00:00.000')
  assert.equal(new Date(noon + 28800000).toISOString().slice(0,10),'9999-12-27','fixture: 9999-12-27 is Monday in Beijing')
  a.env.time = noon
  const view = a.open().inspect()
  assert.equal(view.samples,30)
  assert.equal(view.code,'READY')
  assert.equal(view.quality.overlaps,0,'fixture: with no approved change, the nine held-out rounds open after the training cutoff')
  assert.deepEqual(view.sampleCoverage,coverageFor(lateMondays,{
    prior:{ n:30, training:21, reserved:9, overlaps:0 },
  }),'the latest four-digit Monday is displayed normally; all 30 old fixture rounds are prior and every bin is intact')
  assert.equal(existsSync(a.file),false,'a successful read at the latest four-digit Monday still writes nothing')
  const nextMonday = noon + 7 * 86400000
  assert.equal(new Date(nextMonday).toISOString().startsWith('+010000-01-03T'),true,'fixture: the following Beijing Monday has an expanded five/plus-digit ISO year')
  a.env.time = nextMonday
  assert.throws(()=>a.open().inspect(),{ code:'TRIAL_CHANGED' },
    'a Monday label with a non-four-digit year must not be sliced into a plausible YYYY-MM-DD')
  assert.equal(existsSync(a.file),false,'the out-of-range week is refused before creating any scoring/trial database')
})
await s.run()
