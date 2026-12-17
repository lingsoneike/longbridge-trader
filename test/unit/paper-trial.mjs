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
await s.run()
