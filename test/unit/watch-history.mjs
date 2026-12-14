import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { suite } from './_harness.mjs'
import { createWatchHistory, describeCoverage } from '../../lib/watch-history.js'
import { sessionState } from '../../lib/market.js'
const s = suite('watch-history')
const dir = mkdtempSync(join(tmpdir(),'lb-checks-'))
const stores = []
const open = (name, options={}) => {
  const store = createWatchHistory({file:join(dir,name), markets:['HK','US','HKD'], identity:()=> 'private ledger', ...options})
  stores.push(store)
  return store
}
const MIN=60_000, at=Date.parse('2026-12-14T01:30:00Z')
const tick = (db, stamp, other={}) => db.tick({mode:'paper',at:stamp,note:'private note',...other})
const hk = part => part.markets.find(x=>x.market==='HK')

s.test('elapsed minutes only; same-minute failures and findings survive recovery, no invented lunch or post',()=>{
  const db=open('local')
  assert.equal(db.read('paper',at).available,false)
  assert.equal(existsSync(join(dir,'local')),false)
  tick(db,at-MIN)
  tick(db,at,{overdue:1}); tick(db,at+15000,{unavailable:true}); tick(db,at+30000)
  const current = db.read('paper',at+45000).day
  assert.equal(hk(current).open,0);assert.equal(current.checked,1)
  tick(db,at+MIN,{unavailable:true})
  tick(db,at+3*MIN)
  const part = db.read('paper',at+4*MIN).week
  assert.equal(part.elapsed,574);assert.equal(part.checked,3);assert.equal(part.missing,571)
  assert.equal(part.failed,2);assert.equal(part.flagged,1);assert.equal(part.interruptions,1)
  assert.deepEqual(part.lastRecovery,{before:at+30000,after:at+3*MIN})
  assert.equal(part.gapCount,2)
  assert.deepEqual(part.recentGaps[1],{from:'2026-12-14T01:31:00.000Z',until:'2026-12-14T01:33:00.000Z',minutes:2})
  assert.deepEqual([hk(part).checked,hk(part).open],[2,4])
  assert.deepEqual([hk(part).missing,hk(part).failed,hk(part).flagged,hk(part).gapCount],[2,2,1,1])
  assert.deepEqual(hk(part).longestGap,part.recentGaps[1])
  assert.deepEqual(hk(part).periods.map(x=>x.phase),['pre','open'])
  assert.match(describeCoverage(part),/HK 盘中检查 2\/4/)
  assert.doesNotMatch(JSON.stringify(part),/private/)
  const bytes=readFileSync(join(dir,'local'))
  assert.equal(bytes.includes('private'),false)
  db.read('paper',at+50*MIN)
  assert.deepEqual(readFileSync(join(dir,'local')),bytes)
})
s.test('a local afternoon like Dec 14 separates pre-open minutes, lunch and the actual HK gap',()=>{
  const db=open('afternoon')
  for(let m=40;m<305;m++) tick(db,at+m*MIN,{invalid:m===150?1:0})
  const part=db.read('paper',at+305*MIN).day, market=hk(part)
  assert.deepEqual([part.missing,part.flagged,market.open,market.checked,market.missing,market.flagged],[610,1,245,205,40,0])
  assert.deepEqual(market.longestGap,{from:'2026-12-14T01:30:00.000Z',until:'2026-12-14T02:10:00.000Z',minutes:40})
  assert.match(describeCoverage(part),/HK 盘中检查 205\/245 分钟，未核实 40 分钟.*09:30.*10:10.*北京时间/)
})
s.test('earlier opening gaps do not hide a later paired close or errors after the close',()=>{
  const db=open('opening-and-close'), close=at+390*MIN
  for(let i=40;i<390;i++) tick(db,at+i*MIN+45000)
  tick(db,close+2)
  const before=hk(db.read('paper',close+MIN-1).day)
  assert.equal(before.phases?.post,undefined,'incomplete post minute')
  tick(db,close+MIN,{unavailable:true});tick(db,close+MIN+15000,{overdue:1})
  tick(db,close+2*MIN,{unavailable:true})
  const day=db.read('paper',close+3*MIN).day, market=hk(day), text=describeCoverage(day)
  assert.match(text,/最近需核对：.*09:30.*开盘.*前后两分钟未核实/)
  assert.match(text,/最近切换：.*16:00.*收盘.*相隔 15\.002 秒/)
  assert.match(text,/盘前 0\/570.*午休 60\/60.*盘后 2\/3.*读取失败 2.*异常 1/)
  assert.deepEqual(market.phases.post,{minutes:3,checked:2,missing:1,failed:2,flagged:1})
  assert.deepEqual(market.phases.open,{minutes:330,checked:290,missing:40,failed:0,flagged:0})
  assert.equal(market.boundaries.lastIssue.kind,'open')
  assert.equal(market.boundaries.last.kind,'close')
  assert.equal(market.periods.at(-1).failed,2)
  assert.equal(market.periods.at(-1).flagged,1)
})
s.test('a failed closing minute is described once and is not presented as paired',()=>{
  const db=open('closing-failed'), close=at+390*MIN
  tick(db,close-1);tick(db,close,{unavailable:true})
  const text=describeCoverage(db.read('paper',close+MIN).day)
  assert.equal(text.match(/16:00（北京时间）收盘/g)?.length,1)
  assert.match(text,/最近需核对：.*收盘，后一分钟未核实、读取失败/)
  assert.match(text,/盘后 0\/1.*读取失败 1/)
})
s.test('a natural gap spanning lunch is two trading gaps, with no later post-market flags',()=>{
  const db=open('lunch')
  for(let m=0;m<149;m++) tick(db,at+m*MIN)
  for(let m=212;m<390;m++) tick(db,at+m*MIN)
  tick(db,at+390*MIN,{invalid:1});tick(db,at+391*MIN,{unavailable:true})
  const part=db.read('paper',at+392*MIN).day, market=hk(part)
  assert.deepEqual([part.recentGaps.map(g=>g.minutes),market.gapCount,market.missing,market.failed,market.flagged],[[570,63,1],2,3,0,0])
  assert.deepEqual(market.longestGap,{from:'2026-12-14T05:00:00.000Z',until:'2026-12-14T05:02:00.000Z',minutes:2})
  assert.deepEqual(market.recentGaps.map(g=>g.minutes),[1,2])
})
s.test('a US trading gap across Beijing midnight is clipped in each day but continuous in the week',()=>{
  const db=open('us-midnight'), t=Date.parse('2026-12-14T16:00Z')
  tick(db,t-3*MIN);tick(db,t+3*MIN)
  const {day,week}=db.read('paper',t+4*MIN), {previousDay}=db.read('paper',t+4*MIN,'previous')
  const us=part=>part.markets.find(x=>x.market==='US')
  assert.deepEqual([us(previousDay).recentGaps.at(-1).minutes,us(day).longestGap.minutes,us(week).recentGaps.at(-1).minutes],[2,3,5])
  assert.equal(us(week).missing,us(day).missing+us(previousDay).missing)
  assert.equal(hk(day).longestGap,null)
})
s.test('adjacent completed checks around an exchange boundary can be more than a minute apart',()=>{
  const db=open('boundary-delay')
  tick(db,at-MIN);tick(db,at+1)
  const read=t=>hk(db.read('paper',t).day)
  assert.equal(read(at+MIN-1).boundaries?.total,0,'wait until both minutes are complete')
  const market=read(at+MIN)
  assert.equal(market.missing,0)
  const edge={at:new Date(at).toISOString(),kind:'open',missing:null,intervalMs:60001,failed:false,flagged:false}
  assert.deepEqual(market.boundaries,{total:1,paired:1,delayed:1,failed:0,flagged:0,last:edge,lastIssue:edge})
  assert.deepEqual(market.periods.at(-1).boundary,edge)
  assert.match(describeCoverage(db.read('paper',at+MIN).day),/切换前后均有检查 1\/1.*超过 60 秒 1.*09:30.*开盘/)
})
s.test('lunch and restart use only the nearest minutes, retain failures and flags, and never substitute a later sample',()=>{
  const db=open('boundary-lunch'), lunch=at+150*MIN, resume=lunch+60*MIN, close=resume+180*MIN
  tick(db,lunch-MIN,{overdue:1});tick(db,lunch-15000);tick(db,lunch,{unavailable:true});tick(db,lunch+45000)
  tick(db,resume-2*MIN);tick(db,resume-MIN,{unavailable:true});tick(db,resume)
  tick(db,close-1);tick(db,close+MIN)
  const market=hk(db.read('paper',close+2*MIN).day), b=market.boundaries
  assert.ok(b,'market transition evidence required')
  assert.deepEqual([b.total,b.paired,b.delayed,b.failed,b.flagged],[4,1,0,2,1])
  assert.deepEqual(market.periods.slice(1).map(({boundary:x})=>[x.kind,x.missing,x.intervalMs]),[
    ['open','both',null],['break',null,60000],['resume','before',null],['close','after',null]])
  assert.equal(b.lastIssue.kind,'close')
  assert.equal(b.lastIssue.failed,false)
  assert.equal(market.periods[2].boundary.flagged,true)
  assert.equal(market.periods[2].boundary.failed,true)
})
s.test('US midnight is not a close, DST changes Beijing times and half-days have no fake lunch',()=>{
  for(const [day,hour] of [['2026-07-06',4],['2026-12-14',5]]) {
    const db=open('edge-'+day), midnight=Date.parse(day+'T16:00Z'), close=midnight+hour*60*MIN
    tick(db,midnight-1);tick(db,midnight);tick(db,close-MIN);tick(db,close)
    const us=part=>part.markets.find(x=>x.market==='US').boundaries
    const {day:today,week}=db.read('paper',close+MIN)
    assert.equal(us(today)?.total,1);assert.equal(us(week).total,2)
    assert.equal(us(today).last.kind,'close');assert.equal(us(today).last.at,new Date(close).toISOString())
    assert.equal(us(week).lastIssue.kind,'open');assert.equal(us(today).lastIssue,null)
    assert.equal(us(db.read('paper',close+MIN,'previous').previousDay).total,1)
  }
  const db=open('half-close',{holidays:{HK:['2026-12-25']}}), t=Date.parse('2026-12-24T04:00Z')
  tick(db,t-1);tick(db,t)
  const {day,week}=db.read('paper',t+1440*MIN)
  assert.equal(hk(day).boundaries.total,0);assert.equal(hk(week).boundaries.total,14)
  assert.deepEqual(hk(week).periods.filter(p=>p.date==='2026-12-24' && p.boundary).map(p=>p.boundary.kind),['open','close'])
})
s.test('a cold restart counts the gap even across adjacent minutes; reversed clocks do not backfill',()=>{
  let db=open('resume');tick(db,at);db.close()
  db=open('resume');tick(db,at+MIN+1)
  const part=db.read('paper',at+2*MIN).day
  assert.equal(part.interruptions,1);assert.equal(hk(part).checked,2)
  assert.equal(db.read('paper',at).available,false)
  tick(db,at-3*MIN);assert.equal(db.read('paper',at).available,false)
  tick(db,at+5*MIN);const resumed=db.read('paper',at+6*MIN).day
  assert.equal(resumed.checked,3);assert.equal(resumed.interruptions,2)
  assert.deepEqual(resumed.lastRecovery,{before:at+MIN+1,after:at+5*MIN})
})
s.test('a new ledger, market calendar or broker journal cannot inherit successful checks; live never creates storage',()=>{
  let identity='first'
  const db=open('scope',{identity:()=>identity})
  tick(db,at,{mode:'live'});assert.equal(existsSync(join(dir,'scope')),false)
  tick(db,at);identity='second';assert.equal(db.read('paper',at+MIN).available,false)
  tick(db,at+MIN);assert.equal(db.read('paper',at+2*MIN).day.checked,1)
  tick(db,at+2*MIN,{mode:'broker-paper',unknown:1});assert.equal(db.read('paper',at+3*MIN).available,false)
  const part=db.read('broker-paper',at+3*MIN).day
  assert.deepEqual(db.read('broker-paper',at+3*MIN,'previous'),{available:false})
  assert.equal(part.checked,1);assert.equal(part.flagged,1);db.close()
  const changed=open('scope',{identity:()=>identity, holidays:{HK:['2026-12-14']}})
  tick(changed,at+3*MIN);const current=changed.read('paper',at+4*MIN).day
  assert.equal(current.checked,1);assert.equal(hk(current).open,0);assert.equal(hk(current).periods[0].phase,'closed')
})
s.test('previous Shanghai week survives Monday; unavailable minutes and closed sessions never count as open',()=>{
  const db=open('roll')
  for(const stamp of ['2026-12-14T01:29Z','2026-12-14T01:30Z','2026-12-14T04:00Z','2026-12-14T05:00Z','2026-12-14T08:00Z','2026-12-20T15:59Z','2026-12-20T16:00Z']) tick(db,Date.parse(stamp))
  const {previousWeek,week}=db.read('paper',Date.parse('2026-12-20T16:01Z'))
  const end=Date.parse('2026-12-20T16:01Z')
  const previous=db.read('paper',end,'previous')
  assert.deepEqual(previous.previousWeek,previousWeek)
  assert.equal(previous.week,undefined)
  assert.deepEqual([previous.previousDay.start,previous.previousDay.checked,previous.previousDay.missing],['2026-12-20',1,1439])
  assert.equal(db.read('paper',end).previousDay,undefined)
  assert.equal(previousWeek.elapsed,10080);assert.equal(previousWeek.checked,6)
  assert.equal(hk(previousWeek).open,1650);assert.equal(hk(previousWeek).checked,2)
  assert.deepEqual(hk(previousWeek).periods.slice(0,5).map(x=>[x.phase,x.checked]),[['pre',1],['open',1],['break',1],['open',1],['post',1]])
  assert.equal(week.start,'2026-12-21');assert.equal(week.elapsed,1);assert.equal(week.checked,1)
  tick(db,Date.parse('2026-12-27T16:00Z'));db.close()
  const raw=new DatabaseSync(join(dir,'roll'),{readOnly:true})
  try { assert.equal(raw.prepare('SELECT count(*) AS n FROM minutes').get().n,3) } finally {raw.close()}
})
s.test('HK close and Shanghai midnight clip the final minute without losing or inventing a check',()=>{
  for (const [day,hour,total] of [['2026-12-14','16',330],['2026-12-24','12',150]]) {
    const db=open('close-'+day)
    const close=Date.parse(`${day}T${hour}:00:00+08:00`), midnight=Date.parse(day+'T16:00Z')
    tick(db,close-1,{overdue:1})
    assert.equal(hk(db.read('paper',close-1).day).open,total-1)
    tick(db,close,{unavailable:true})
    const final=db.read('paper',close).day
    assert.deepEqual([hk(final).checked,hk(final).open,final.flagged,final.failed],[1,total,1,0])
    tick(db,close+15000)
    const post=db.read('paper',close+MIN).day
    assert.deepEqual([hk(post).checked,post.checked,post.failed,post.flagged],[1,2,1,1])
    assert.deepEqual([hk(post).missing,hk(post).gapCount,hk(post).failed,hk(post).flagged],[total-1,total===330?2:1,0,1])
    assert.equal(hk(post).longestGap.until,new Date(close-MIN).toISOString())
    assert.equal(hk(post).periods.at(-1).phase,'post')
    assert.equal(hk(post).periods.at(-1).checked,1)
    tick(db,midnight-1);tick(db,midnight)
    const yesterday=db.read('paper',midnight,'previous').previousDay
    assert.deepEqual([yesterday.elapsed,yesterday.checked,yesterday.interruptions,hk(yesterday).checked],[1440,3,1,1])
    const next=db.read('paper',midnight+MIN).day
    assert.deepEqual([next.checked,next.interruptions,next.flagged,next.failed],[1,0,0,0])
  }
})
s.test('last week retains its recovery after rollover even when Sunday ended with missed or failed checks',()=>{
  const start=at-570*MIN, end=start+10080*MIN
  let db=open('edge')
  tick(db,start-3*MIN+1,{invalid:1});tick(db,start-MIN,{unavailable:true})
  tick(db,start,{unavailable:true});tick(db,start+MIN)
  const before=db.read('paper',end-1).week
  assert.deepEqual([before.interruptions,before.checked,before.failed,before.flagged],[1,1,1,0])
  db.close();db=open('edge');tick(db,end)
  const result=db.read('paper',end+MIN)
  assert.equal(result.previousWeek.interruptions,1,'recovery must not disappear when a week becomes previous')
  assert.deepEqual(result.previousWeek.lastRecovery,before.lastRecovery)
  assert.deepEqual([result.previousWeek.checked,result.previousWeek.failed,result.previousWeek.flagged],[1,1,0])
  assert.equal(result.week.interruptions,1)
  assert.deepEqual(db.read('paper',end+MIN,'previous').previousWeek,result.previousWeek)
})
s.test('boundary evidence is bounded per identity, never a sample for another week or account',()=>{
  const start=at-570*MIN, week=10080*MIN, end=start+week
  let key='A'
  const db=open('bounded',{identity:()=>key})
  const read=()=>db.read('paper',end+MIN,'previous').previousWeek
  const counts=()=>{
    const raw=new DatabaseSync(join(dir,'bounded'),{readOnly:true})
    try { return raw.prepare('SELECT m FROM minutes WHERE m < ? ORDER BY m').all(start/MIN).map(r=>r.m) }
    finally { raw.close() }
  }
  tick(db,start-9*MIN);tick(db,start-4*MIN);key='B';tick(db,start-2*MIN)
  key='C';tick(db,start-MIN,{unavailable:true})
  for (const id of ['A','B','C']) {key=id;tick(db,start)}
  for (const [id,offset] of [['A',4],['B',2],['C',0]]) {
    key=id;tick(db,end)
    const part=read()
    assert.equal(part.checked,1);assert.equal(part.failed,0)
    assert.deepEqual(part.lastRecovery,offset?{before:start-offset*MIN,after:start}:null)
  }
  assert.deepEqual(counts(),[start/MIN-4,start/MIN-2])
  tick(db,end+week)
  assert.deepEqual(counts(),[])
})
s.test('a boundary older than the preceding week cannot create a new interruption after prolonged absence',()=>{
  const start=at-570*MIN, week=10080*MIN, db=open('absent')
  tick(db,start-week-MIN);tick(db,start)
  const current=db.read('paper',start+MIN)
  assert.equal(current.week.interruptions,0)
  assert.equal(current.previousWeek.checked,0)
  tick(db,start+week)
  assert.equal(db.read('paper',start+week+MIN).previousWeek.interruptions,0)
})
s.test('a synthetic 10,080-minute week preserves a two-minute outage inside a single HK session',()=>{
  const db=createWatchHistory({file:':memory:',markets:['HK','US'],identity:()=> 'synthetic'})
  stores.push(db)
  const start=at-570*MIN
  for(let i=0;i<10080;i++) {
    if(i===600 || i===601) continue
    tick(db,start+i*MIN,{invalid:i===603?1:0})
  }
  const {previousWeek:week,day}=db.read('paper',start+10080*MIN)
  assert.deepEqual([week.elapsed,week.checked,week.missing,week.flagged,week.interruptions],[10080,10078,2,1,1])
  assert.deepEqual(week.longestGap,{from:'2026-12-14T02:00:00.000Z',until:'2026-12-14T02:02:00.000Z',minutes:2})
  assert.deepEqual(week.markets.map(x=>[x.market,x.checked,x.open]),[['HK',1648,1650],['US',1950,1950]])
  assert.deepEqual(hk(week).longestGap,week.longestGap)
  assert.deepEqual(week.markets.map(x=>[x.missing,x.gapCount,x.flagged]),[[2,1,1],[0,0,0]])
  assert.deepEqual(week.markets.map(({boundaries:b})=>[b.total,b.paired,b.delayed,b.lastIssue]),[[20,20,0,null],[10,10,0,null]])
  for (const market of week.markets) {
    for (const key of ['minutes','checked','missing','failed','flagged']) {
      assert.equal(Object.values(market.phases).reduce((n,x)=>n+x[key],0),key==='minutes'?week.elapsed:week[key])
    }
    assert.deepEqual(Object.values(market.phases.open),[market.open,market.checked,market.missing,market.failed,market.flagged])
  }
  assert.equal(hk(day).boundaries.total,0)
  assert.equal(day.elapsed,0);assert.equal(day.checked,0)
})
s.test('DST, half days and holidays: market windows agree with exchange-local sessions and never double count',()=>{
  const holidays={US:['2026-12-25'],HK:['2026-12-25']}
  for (const day of ['2026-03-10','2026-11-03','2026-12-27']) {
    const db=open(day,{markets:['HK','CN','US'],holidays})
    const time=Date.parse(day+'T15:59:00Z');tick(db,time)
    const {week,previousWeek}=db.read('paper',time)
    for (const part of [week,previousWeek]) for (const row of part.markets) {
      assert.equal(row.periods.reduce((n,p)=>n+p.minutes,0),part.elapsed)
      const trading=row.periods.filter(p=>p.phase==='open')
      assert.equal(row.missing,trading.reduce((n,p)=>n+p.minutes-p.checked,0))
      for (const gap of row.recentGaps) assert.ok(trading.some(p=>p.from<=gap.from && p.until>=gap.until))
      for (const p of row.periods) {
        for (const stamp of [Date.parse(p.from),Date.parse(p.until)-1]) {
          const state=sessionState(row.market,stamp,{holidays})
          assert.deepEqual([p.date,p.phase],[state.date,state.session])
        }
      }
    }
    if (day==='2026-12-27') {
      assert.equal(hk(week).open,3*330+150)
      assert.equal(week.markets.find(x=>x.market==='US').open,3*390+210)
    }
  }
})
s.test('the last five missing intervals are bounded, and a corrupt row invalidates even cached totals',()=>{
  const db=open('corrupt')
  for(let i=0;i<20;i+=2) tick(db,at+i*MIN)
  const part=db.read('paper',at+20*MIN).day
  assert.equal(part.gapCount,11);assert.equal(part.recentGaps.length,5)
  assert.deepEqual([hk(part).gapCount,hk(part).recentGaps.length,hk(part).missing],[10,5,10])
  assert.equal(part.recentGaps.at(-1).minutes,1)
  const writer=new DatabaseSync(join(dir,'corrupt'))
  try { writer.exec('PRAGMA ignore_check_constraints=ON; UPDATE minutes SET flagged=5') } finally {writer.close()}
  assert.deepEqual(db.read('paper',at+20*MIN),{available:false})
})
s.test('damaged database and writer contention withhold history without throwing or changing the bad file',()=>{
  const file=join(dir,'broken');writeFileSync(file,'private damaged file')
  const db=open('broken');tick(db,at)
  assert.deepEqual(db.read('paper',at+MIN),{available:false});assert.equal(readFileSync(file,'utf8'),'private damaged file')
  assert.match(describeCoverage(null),/不可用/)
  const next=open('lock');tick(next,at)
  const lock=new DatabaseSync(join(dir,'lock'))
  try {
    lock.exec('BEGIN IMMEDIATE');tick(next,at+MIN);assert.equal(next.read('paper',at+MIN).available,false)
  } finally {lock.close()}
  tick(next,at+2*MIN);assert.equal(next.read('paper',at+3*MIN).day.checked,2)
})
try { await s.run() } finally {
  for (const store of stores) store.close()
  assert.equal(dirnameOfTest(dir),true)
  rmSync(dir,{recursive:true,force:true})
}
function dirnameOfTest(path) { return path.startsWith(join(tmpdir(),'lb-checks-')) && /^[a-zA-Z0-9]{6}$/.test(path.slice(-6)) }
