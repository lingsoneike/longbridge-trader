// Historical observations, 14 Dec 2026 (HK). The desktop returned normalized
// ticks, not raw CLI rows. Reconstruct only the fields assessTape consumes;
// '*' means non-regular, NOT an assertion about the original exchange code.
import assert from 'node:assert/strict'
import test from 'node:test'
import { sessionState } from '../../lib/market.js'
import { assessTape, describeTape } from '../../lib/team/research-tape.js'
import { validateResearchPrints } from '../../lib/team/research-model-transport.js'
import { createObserveTool } from '../../lib/tools/observe.js'

const t = clock => Date.parse(`2026-12-14T${clock}+08:00`)
const first = {pipeline:'PL000005', symbol:'2801.HK'}
const second = {pipeline:'PL000006', symbol:'2840.HK'}
const observations = [
  [first, 1797211742896, 'closed', [[1797211204000,'20.460',1000,false]]],
  [second,1797211762755, 'closed', [[1797211204000,'2665.000',69,false]]],
  [first, 1797211820854, 'insufficient', [[1797211800000,'20.500',400,true],[1797211800000,'20.500',200,true]]],
  [second,1797211838355, 'recent', [[1797211820000,'2673.000',10,true],[1797211822000,'2673.000',1,true]]],
]

async function replay(index, checkedAt) {
  const [{pipeline,symbol},fetchedAt,state,prints] = observations[index]
  const rows = prints.map(([at,price,volume,regular]) => ({
    time:new Date(at).toISOString().replace('.000Z','Z'), price, volume:String(volume), type:regular?'':'*',
  }))
  const read = {mode:'paper',pipeline,...assessTape(rows,symbol,fetchedAt)}
  assert.equal(read.state,state)
  assert.equal(read.orderAuthority,false)
  assert.deepEqual(read.ticks.map(p=>[p.at,p.price,p.volume,p.regular]),prints)
  let calls=0
  const observe=createObserveTool({ settings:{paperOnly:true}, effectiveMode:()=> 'paper', now:()=>checkedAt??fetchedAt,
    tape:async(id,mode)=>{calls++; assert.equal(id,pipeline); assert.equal(mode,'paper'); return read} })
  const {data}=JSON.parse(await observe({view:'tape',pipeline,format:'json'}))
  assert.equal(calls,1)
  assert.equal(data.orderAuthority,false)
  assert.equal(data.diagnosis.checkedAt,checkedAt??fetchedAt)
  assert.equal(data.fetchedAt,fetchedAt)
  return data
}

test('recorded watch timestamps: HK changes to open while US stays closed, not proof of trades',()=>{
  for(const [at,phase] of [[1797211724242,'pre'],[1797211814306,'open'],[1797211844332,'open']]) {
    assert.equal(sessionState('HK',at).session,phase)
    assert.equal(sessionState('US',at).session,'closed')
  }
  assert.equal(1797211814306-t('09:30:00'),14306)
})

test('both pre-open observations are non-regular, short and stale, not tomorrow’s or the next session’s facts',async()=>{
  for(const i of [0,1]) {
    const read=await replay(i)
    assert.deepEqual(read.diagnosis.blockers,['closed','short','stale','special','outside'])
    assert.equal(read.diagnosis.nextOpenToday,t('09:30:00'))
    assert.equal((await replay(i,t('09:30:01'))).diagnosis.usable,false)
    assert.equal('validUntil' in read,false)
  }
})

test('same-second prints of different sizes are not independent times',async()=>{
  const same=await replay(2)
  assert.equal(same.session,'open')
  assert.equal(same.diagnosis.usable,false)
  assert.deepEqual(same.diagnosis.blockers,['sameSecond'])
  assert.match(describeTape(same),/两笔在同一秒/)
  assert.equal('validUntil' in same,false)
  const {source,symbol,fetchedAt,ticks}=same
  assert.throws(()=>validateResearchPrints({source,symbol,fetchedAt,ticks,validUntil:t('09:31:00')},symbol,fetchedAt),
    {code:'RESEARCH_TAPE_UNAVAILABLE'})
})

test('same-price prints two seconds apart: readout and transport agree at both observed times and the boundary',async()=>{
  const {source,symbol,fetchedAt,ticks,validUntil}=await replay(3)
  assert.equal(validUntil,t('09:31:20'))
  const tape={source,symbol,fetchedAt,ticks,validUntil}
  for(const [at,remaining] of [[fetchedAt,41645],[1797211855437,24563],[validUntil,0]]) {
    const data=await replay(3,at)
    assert.equal(data.diagnosis.usable,true)
    assert.equal(data.diagnosis.remainingMs,remaining)
    assert.deepEqual(validateResearchPrints(tape,symbol,at),tape)
  }
  for(const at of [validUntil+1,1797211896472]) {
    const data=await replay(3,at)
    assert.deepEqual(data.diagnosis.blockers,['stale','expired'])
    assert.equal(data.diagnosis.usable,false)
    assert.equal('validUntil' in data,false)
    assert.throws(()=>validateResearchPrints(tape,symbol,at),{code:'RESEARCH_TAPE_UNAVAILABLE'})
  }
})
