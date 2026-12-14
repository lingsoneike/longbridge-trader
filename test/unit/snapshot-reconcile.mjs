import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { reconcileStep } from '../../lib/snapshot-reconcile.js'
import { inspectBrokerPaperOrders } from '../../lib/team/broker-paper-preflight.js'
import { paperJournalRef } from '../../lib/paper-journal-scope.js'
import { upsertLiveIntent } from '../../lib/live-journal.js'

const s = suite('snapshot-reconcile')

const now = Date.parse('2026-11-30T02:00:00Z')
const intent = {
  clientRequestId: 'c1',
  ticketId: 'T1',
  state: 'submitting',
  at: new Date(now - 1000).toISOString(),
}

s.test('non-broker modes or no trade skip reconcile entirely', () => {
  assert.equal(reconcileStep({ brokerLike: false, brokerTrade: {}, intents: [], orders: [], now }), null)
  assert.equal(reconcileStep({ brokerLike: true, brokerTrade: null, intents: [], orders: [], now }), null)
})

s.test('a matched order patches the intent and is described', () => {
  const step = reconcileStep({
    brokerLike: true,
    brokerTrade: {},
    intents: [intent],
    orders: [{ orderId: 'O9', remark: 'lbt:T1', status: 'New' }],
    now,
    statusName: (v) => String(v),
  })
  assert.equal(step.changes.length, 1)
  assert.equal(step.intents[0].orderId, 'O9')
  assert.equal(step.intents[0].state, 'accepted')
  assert.equal(step.block.matched, 1)
  assert.equal(step.block.at, new Date(now).toISOString())
  assert.equal(step.audit.changed, 1)
  assert.equal(step.gate.unknown, step.block.unknown)
})

s.test('a rising unknown count is audited even with no patches', () => {
  const step = reconcileStep({
    brokerLike: true,
    brokerTrade: {},
    intents: [{ ...intent, orderId: null, state: 'submitting', at: now - 10 * 60_000 }],
    orders: [],
    now,
    statusName: (v) => String(v),
    previousUnknown: 0,
  })
  assert.equal(step.changes.length, 0)
  assert.ok(step.audit, 'unknown growth must be recorded')
  assert.equal(step.audit.changed, 0)
})

s.test('a drop patch removes the intent', () => {
  const old = { clientRequestId: 'c2', ticketId: 'T2', state: 'filled', orderId: 'O1', at: now - 10 * 86400000 }
  const step = reconcileStep({
    brokerLike: true,
    brokerTrade: {},
    intents: [old],
    orders: [],
    now,
    statusName: (v) => String(v),
  })
  assert.equal(step.intents.length, 0, 'a terminal stale intent is pruned')
})

s.test('legacy and foreign paper rows count as unverified without disclosing order details or clearing preflight', () => {
  const creds = { appKey:'key', appSecret:'secret', accessToken:'one' }
  const paperRef = paperJournalRef(creds)
  for (const key of Object.keys(creds)) {
    assert.notEqual(paperJournalRef({...creds,[key]:'changed'}), paperRef)
    assert.equal(paperJournalRef({...creds,[key]:''}), null)
  }
  const base = { ...intent, venue:'broker-paper', state:'accepted', orderId:'O9', ticketId:'T99' }
  const opts = { brokerLike:true, brokerTrade:{}, venue:base.venue, paperRef, now, statusName:String,
    orders:[{orderId:'O9',remark:'lbt:T99',status:'New'}] }
  for (const ref of [null, 'other', 'f'.repeat(64)]) {
    const input = { ...opts, intents:[{...base, paperRef:ref}] }
    const result = reconcileStep(input)
    assert.equal(result.gate.unknown,1)
    assert.deepEqual(result.changes,[])
    assert.doesNotMatch(JSON.stringify([result.audit,result.block]), /O9|T99|c1|paperRef/)
    assert.equal(inspectBrokerPaperOrders(input).clean,false)
  }
  assert.equal(inspectBrokerPaperOrders({...opts,intents:[{...base,paperRef}]}).clean,true)
})

s.test('same broker id and request id on two credentials and live remain independent through patch and expiry', () => {
  const paperRef = 'a'.repeat(64)
  const current = {...intent,venue:'broker-paper',paperRef,orderId:'O9',state:'accepted'}
  const other = {...current,paperRef:'b'.repeat(64)}
  const live = {...intent,venue:'live',orderId:'O9'}
  const intents = upsertLiveIntent([other,live], current,now)
  assert.equal(intents.length,3)
  const opts = { brokerLike:true,brokerTrade:{},venue:'broker-paper',paperRef,now,statusName:String,intents }
  const step = reconcileStep({...opts,orders:[{orderId:'O9',remark:'lbt:T1',status:'Filled'}]})
  assert.deepEqual(step.intents.slice(0,2),[other,live])
  assert.equal(step.intents[2].state,'filled')
  assert.equal(step.gate.unknown,1)
  const later = reconcileStep({...opts,intents:step.intents,orders:[],now:now+10*86400000})
  assert.deepEqual(later.intents,[other,live])
})

await s.run()
