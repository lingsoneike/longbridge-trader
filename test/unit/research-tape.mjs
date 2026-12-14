import assert from 'node:assert/strict'
import test from 'node:test'
import { cliResearchTrades } from '../../lib/cli.js'
import { assessTape, createResearchTape, describeTape, diagnoseTape } from '../../lib/team/research-tape.js'
import { createResearchModelTransport, validateResearchModelContext } from '../../lib/team/research-model-transport.js'
import { createObserveTool } from '../../lib/tools/observe.js'

const symbol = '2801.HK', pipeline = 'PL000005'
const now = Date.parse('2026-12-11T02:10:00Z')
const raw = at => ({time:new Date(at).toISOString().replace('.000Z','Z'),price:'20.520',volume:'1200',type:'',direction:'Up'})
const pair = at => [raw(at-2000),raw(at-1000)]
const rows = pair(now)
const settings = { paperOnly:true, allowedMarkets:['HK'], useCli:true }
const state = () => ({ plan:{ id:pipeline, enabled:true, crewRequired:true, currency:'HKD', markets:['HK'], symbols:[symbol] },
  crew:{ id:'CR000005', pipeline, enabled:true }, epoch:1 })

test('single-symbol CLI only, no trailing documents, shell, retries or argument injection', async () => {
  let calls = 0
  const options = { binary:'synthetic',timeoutMs:50000,async execute(binary,args,opts) {
    calls++
    assert.equal(binary,'synthetic')
    assert.deepEqual(args,['trades',symbol,'--count','2','--format','json'])
    assert.equal(opts.timeout,8000)
    assert.equal(opts.shell,undefined)
    return { stdout:JSON.stringify(rows)+(calls===2?'[]':'') }
  } }
  for (const bad of ['1.HK\n','--help','AAPL.US','2.HK 3.HK', [symbol],null]) await assert.rejects(cliResearchTrades(bad,options))
  assert.deepEqual(await cliResearchTrades(symbol,options),rows)
  await assert.rejects(cliResearchTrades(symbol,options))
  assert.equal(calls,2)
})

test('strict decimals, times, order and instrument; never infer a price or interpolate a missing tick', () => {
  const check = input => assessTape(input,symbol,now)
  for (const patch of [{price:'0'},{price:1},{price:'1e2'},{volume:'-1'},{volume:'1.00'},{time:undefined},
    {time:'2026-02-30T02:10:00Z'},{time:'2026-12-11T02:10:01Z'},{symbol:'700.HK'},{error:'private'},{type:null}]) {
    const data = check([rows[0],{...rows[1],...patch}])
    assert.equal(data.state,'invalid')
    assert.deepEqual(data.ticks,[])
  }
  for (const bad of [null,{},[...rows,rows[1]],rows.toReversed(),[null],Array(2)]) assert.equal(check(bad).state,'invalid')
  assert.equal(check([]).state,'missing')
  assert.equal(check([rows[0]]).state,'insufficient')
  assert.equal(check([rows[0],rows[0]]).state,'insufficient')
  assert.equal(check([rows[0],{...rows[1],type:'U'}]).state,'outside')
  assert.equal(check([raw(now-61000),rows[1]]).state,'stale')
  assert.equal(check(rows).state,'recent')
  assert.equal(check(rows).validUntil,now+58000)
})

test('weekend, configured holiday, midday, reopen and end of session are fenced', () => {
  const at = text => Date.parse(`2026-12-11T${text}Z`)
  const read = t => assessTape(pair(t),symbol,t)
  assert.equal(assessTape(rows,symbol,now,{HK:['2026-12-11']}).state,'closed')
  assert.equal(read(now+86400000).state,'closed')
  assert.equal(read(at('04:00:00')).state,'closed')
  assert.equal(read(at('05:00:01')).state,'outside')
  for (const t of [at('04:00:00'),at('08:00:00')]) assert.equal(read(t-1000).validUntil,t-1)
  const historical = assessTape(rows,symbol,now+86400000)
  assert.equal(historical.validUntil,undefined)
  assert.match(describeTape({...historical,pipeline}),/仅供历史参考[\s\S]*2026-12-11 10:09:58[\s\S]*不用于下单/)
})

test('pre-market diagnosis retains independent blockers and local calendar boundaries', () => {
  const pre = Date.parse('2026-12-14T00:02:00Z')
  const source = [raw(now),{...raw(Date.parse('2026-12-11T08:08:34Z')),type:'U'}]
  const check = (at, holidays) => diagnoseTape(assessTape(source,symbol,at,holidays),at,holidays)
  const historical = check(pre)
  assert.deepEqual(historical.diagnosis,{checkedAt:pre,session:'pre',nextOpenToday:Date.parse('2026-12-14T01:30:00Z'),
    blockers:['closed','stale','special','outside'],usable:false,remainingMs:null})
  assert.match(describeTape({...historical,pipeline}),/盘前。.*超过 60 秒.*特殊成交.*不在连续交易时段[\s\S]*09:30:00/)
  assert.equal(check(pre,{HK:['2026-12-14']}).diagnosis.nextOpenToday,null)
  for (const at of ['2026-12-13T00:02:00Z','2026-12-14T08:00:00Z','2026-12-24T04:00:00Z']) {
    assert.equal(check(Date.parse(at)).diagnosis.nextOpenToday,null)
  }
  assert.equal(check(Date.parse('2026-12-14T04:00:00Z')).diagnosis.nextOpenToday,Date.parse('2026-12-14T05:00:00Z'))
  for (const [input,reason] of [[[], 'missing'],[[null],'invalid'],[[rows[0]],'short'],[[rows[0],rows[0]],'sameSecond']]) {
    assert.deepEqual(diagnoseTape(assessTape(input,symbol,now),now).diagnosis.blockers,[reason])
  }
})

test('observe rechecks the exact report timestamp; no extension, mutation, second fetch or new authority', async () => {
  let clock = now, calls = 0
  const data = { ...assessTape(rows,symbol,now), pipeline, mode:'paper' }
  const tool = createObserveTool({settings,effectiveMode:()=> 'paper',now:()=>clock,
    tape:async()=>{calls++;return data}})
  const query = {view:'tape',pipeline,format:'json'}
  const report = async at => {
    clock = at
    const {generatedAt,data:result}=JSON.parse(await tool(query))
    assert.equal(Date.parse(generatedAt),result.diagnosis.checkedAt)
    assert.equal(result.orderAuthority,false)
    return result
  }
  assert.equal((await report(now)).diagnosis.remainingMs,58000)
  assert.equal((await report(data.validUntil)).diagnosis.usable,true)
  const expired = await report(data.validUntil+1)
  assert.deepEqual(expired.diagnosis.blockers,['stale','expired'])
  assert.equal(expired.state,'stale')
  assert.equal('validUntil' in expired,false)
  assert.doesNotMatch(await tool({...query,format:'text'}),/均在最近|满足双笔条件/)
  await assert.rejects(report(now-1),/时间异常/)
  assert.equal(calls,5)
  assert.equal(data.state,'recent')
  assert.equal('diagnosis' in data,false)
  const lunch = Date.parse('2026-12-11T04:00:00Z')
  const fresh = assessTape(pair(lunch-1000),symbol,lunch-1000)
  assert.equal(diagnoseTape(fresh,lunch-1).diagnosis.usable,true)
  const stopped = diagnoseTape(fresh,lunch)
  assert.equal(stopped.state,'closed')
  assert.deepEqual(stopped.diagnosis.blockers,['closed','expired'])
})

test('cannot read out of scope, cross a mode epoch, overlap or disclose CLI errors', async () => {
  const active = state()
  let calls=0, release
  const tape = createResearchTape({settings,resolve:()=>active,now:()=>now,read:async code => {
    assert.equal(code,symbol)
    if (++calls===1) return new Promise(resolve=>{release=resolve})
    if (calls===2) throw Error('secret stderr')
    return rows.map(row=>({...row,token:'private'}))
  }})
  for (const id of ['PL000004','PL000005\n',symbol,null]) await assert.rejects(tape(id,'paper'))
  await assert.rejects(tape(pipeline,'live'))
  active.crew.enabled=false
  await assert.rejects(tape(pipeline,'paper'))
  active.crew.enabled=true
  active.plan.symbols.push('700.HK')
  await assert.rejects(tape(pipeline,'paper'))
  active.plan.symbols.pop()
  await assert.rejects(tape(pipeline,'paper',AbortSignal.abort()))
  assert.equal(calls,0)
  const pending=tape(pipeline,'paper')
  await assert.rejects(tape(pipeline,'paper'),/正在读取/)
  active.epoch++
  release(rows)
  await assert.rejects(pending,/团队计划/)
  const tool = createObserveTool({tape,settings,effectiveMode:()=> 'broker-paper'})
  const query = {view:'tape',pipeline,format:'json'}
  const denied = await tool(query)
  assert.equal(JSON.parse(denied).data.state,'unavailable')
  assert.doesNotMatch(denied,/secret/)
  const result=await tool(query)
  assert.doesNotMatch(result,/private|token|direction/)
  assert.equal(JSON.parse(result).data.orderAuthority,false)
  for (const change of [{settings:{}},{effectiveMode:()=> 'live'},{tape:undefined}]) {
    await assert.rejects(createObserveTool({settings,tape,effectiveMode:()=> 'paper',...change})(query))
  }
  assert.equal(calls,3)
})

test('only the detached, recent two-print projection may leave; expiry during either turn denies the result', async t => {
  let clock=now
  t.mock.method(Date,'now',()=>clock)
  const {source,fetchedAt,ticks,validUntil}=assessTape(rows,symbol,now)
  const tape={source,symbol,fetchedAt,ticks,validUntil}
  const context={schema:'longbridge-research-input-v2',symbols:[symbol],rules:[],factsAvailable:true,orderAuthority:false,tape}
  const copy=validateResearchModelContext(context)
  assert.deepEqual(copy,context)
  assert.notEqual(copy.tape.ticks[0],tape.ticks[0])
  assert.ok(Object.isFrozen(copy.tape.ticks[1]))
  for (const bad of [{source:'quote'},{symbol:'700.HK'},{validUntil:validUntil+1},{fetchedAt:now+1},{account:'private'},
    {ticks:[ticks[0],ticks[0]]},{ticks:[ticks[0],{...ticks[1],regular:false}]},{ticks:[ticks[0],{...ticks[1],note:'private'}]},
    {ticks:new Proxy(ticks,{ownKeys(){assert.fail('proxy')}})}]) {
    assert.throws(()=>validateResearchModelContext({...context,tape:{...tape,...bad}}),/TAPE_UNAVAILABLE/)
  }
  for (const change of [{schema:'longbridge-research-input-v1'},{factsAvailable:false},{orderAuthority:true},{symbols:[symbol,'700.HK']}]) {
    assert.throws(()=>validateResearchModelContext({...context,...change}),/MODEL_CONTEXT/)
  }
  let calls=0
  const model='offline'
  const transport=createResearchModelTransport({endpoint:'https://fixture.invalid/chat/completions',model,apiKey:'fixture',timeoutMs:2000},
    {fetchImpl:async (_,request)=>{
      const {messages}=JSON.parse(request.body)
      assert.deepEqual(JSON.parse(messages[1].content).context,copy)
      assert.match(messages[0].content,/not a quote/)
      assert.doesNotMatch(request.body,/PL000005|CR000005|private/)
      if (++calls===2) clock=validUntil+1
      const content=calls===1?'no-trade':JSON.stringify({symbol,confidence:0.1,thesis:'Too little data.'})
      return Response.json({object:'chat.completion',model,choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content}}]})
    }})
  const signal=new AbortController().signal
  assert.equal(await transport.complete({role:'reader',readerDecision:null,signal,context}),'no-trade')
  await assert.rejects(transport.complete({role:'reviewer',readerDecision:'no-trade',signal,context}),/TAPE_UNAVAILABLE/)
  await assert.rejects(transport.complete({role:'reader',readerDecision:null,signal,context}),/TAPE_UNAVAILABLE/)
  assert.equal(calls,2)
})
