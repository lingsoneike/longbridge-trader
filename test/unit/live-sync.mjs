import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { matchUnresolvedIntents, isUnresolvedIntent } from '../../lib/live-sync.js'
import { upsertLiveIntent } from '../../lib/live-journal.js'

const s = suite('live-sync')
const upsert = upsertLiveIntent

s.test('joins an unresolved intent to a broker order by the lbt remark', () => {
  const live = [{ clientRequestId: 'c1', ticketId: 'T1', state: 'unknown' }]
  const orders = [{ orderId: '7799', remark: 'lbt:T1 algo' }]
  const r = matchUnresolvedIntents(live, orders, { upsertLiveIntent: upsert })
  assert.equal(r.changed, 1)
  assert.equal(r.matches[0].orderId, '7799')
  assert.equal(r.liveOrders[0].state, 'accepted')
  assert.equal(r.liveOrders[0].orderId, '7799')
})

s.test('an order with another marker does not match', () => {
  const live = [{ clientRequestId: 'c1', ticketId: 'T1', state: 'unknown' }]
  const r = matchUnresolvedIntents(live, [{ orderId: '1', remark: 'lbt:T2' }], { upsertLiveIntent: upsert })
  assert.equal(r.changed, 0)
  assert.equal(r.liveOrders[0].orderId, undefined)
})

s.test('only unresolved rows are considered', () => {
  const live = [
    { clientRequestId: 'c1', ticketId: 'T1', state: 'accepted', orderId: '1' },
    { clientRequestId: 'c2', ticketId: 'T2', state: 'rejected' },
    { clientRequestId: 'c3', ticketId: null, state: 'unknown' },
  ]
  assert.equal(live.filter(isUnresolvedIntent).length, 0)
  const r = matchUnresolvedIntents(live, [{ orderId: '2', remark: 'lbt:T2' }], { upsertLiveIntent: upsert })
  assert.equal(r.changed, 0)
})

s.test('no orders or null rows means no change', () => {
  const live = [{ clientRequestId: 'c1', ticketId: 'T1', state: 'unknown' }]
  assert.equal(matchUnresolvedIntents(live, null, { upsertLiveIntent: upsert }).changed, 0)
  assert.equal(matchUnresolvedIntents(null, [], { upsertLiveIntent: upsert }).changed, 0)
})

s.test('multiple intents resolve independently and match order is kept', () => {
  const live = [
    { clientRequestId: 'c1', ticketId: 'T1', state: 'unknown' },
    { clientRequestId: 'c2', ticketId: 'T2', state: 'unknown' },
  ]
  const orders = [
    { orderId: '10', remark: 'lbt:T2' },
    { orderId: '11', remark: 'x lbt:T1 y' },
  ]
  const r = matchUnresolvedIntents(live, orders, { upsertLiveIntent: upsert })
  assert.equal(r.changed, 2)
  assert.equal(r.matches.map((m) => m.orderId).join(','), '11,10')
  assert.equal(r.liveOrders.map((row) => row.orderId).join(','), '11,10')
  assert.ok(r.liveOrders.every((row) => row.state === 'accepted'))
})

s.test('ambiguous legacy ticket, reused broker id and mixed markers cannot resolve a lost reply', () => {
  const intent = { clientRequestId:'one', ticketId:'T000001', state:'unknown', symbol:'700.HK', venue:'broker-paper' }
  const match = { orderId:'10', remark:'lbt:T000001', symbol:'700.HK' }
  const join = (others, rows) => matchUnresolvedIntents([intent, ...others], rows, { upsertLiveIntent:upsert, venue:'broker-paper' })
  for (const orders of [[match, {...match,orderId:'11',symbol:'1.HK'}], [match,{...match,remark:''}], [match,{...match,orderId:'11',remark:'lbt:T000001 lbt:T000002'}], [{...match,remark:'lbt:T000001 lbt:T000002'}]]) {
    assert.equal(join([],orders).changed, 0)
  }
  for (const patch of [{}, {ticketId:'T000002',orderId:'10'}, {ticketId:'T000002',clientRequestId:'one'}]) {
    assert.equal(join([{...intent,clientRequestId:'two',...patch}], [match]).changed, 0)
  }
  const result = join([{...intent,clientRequestId:'two',venue:'live'}], [match])
  assert.equal(result.changed, 1)
  assert.equal(result.liveOrders.find(x => x.venue === 'live').state, 'unknown')
})

await s.run()
