import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import { createPaperTrial } from '../../lib/paper-trial.js'
import { trialLedger, addPair } from '../trial-ledger.mjs'
const s = suite('paper-trial')
function setup(n=30) {
  const paper = trialLedger(n), file = join(s.dir('trial'),'trial.sqlite')
  const env = { locked:true, mode:'paper', epoch:1, time:Date.now() }
  const open = () => createPaperTrial({ file, paper, scope:()=>env, now:()=>env.time })
  return { paper, file, env, open, ...open() }
}
const accept = ({token}) => ({ token, change:'apply', confirm:'APPLY_PAPER_TRIAL' })
const rollback = ({token}) => ({ token, change:'revert', confirm:'REVERT_PAPER_TRIAL' })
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
  assert.equal(b.inspect(true).token,undefined)
  writeFileSync(b.file,'broken storage')
  assert.throws(()=>b.inspect(true),{code:'TRIAL_STORAGE'})
  assert.equal(readFileSync(b.file,'utf8'),'broken storage')
})
await s.run()
