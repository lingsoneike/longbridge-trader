import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync, readFileSync, writeFileSync, rmSync, realpathSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { dirname, join, basename } from 'node:path'
import { suite } from './_harness.mjs'
import { createWatchHistory } from '../../lib/watch-history.js'
import { checkPaperWatch, hkCloseSummary, hkWeekSummary } from '../../scripts/check-paper-watch.mjs'

const s=suite('check-paper-watch'), root=realpathSync(s.dir('lb-watch-read'))
const paper=join(root,'private-paper.json'), file=join(root,'checks.sqlite')
const createdAt='2026-12-01T10:00:00Z', content=JSON.stringify({createdAt,orders:[],note:'private-note'})
writeFileSync(paper,content)
const close=Date.parse('2026-12-14T16:00+08:00'), end='2026-12-14T16:01+08:00', now=close+120000
const store=(changes={})=>createWatchHistory({file,markets:['HK','US'],holidays:{},identity:()=>[paper,createdAt],...changes})
const check=(until=end,clock=now,expected)=>checkPaperWatch([paper,file,until,...(expected?[expected]:[])],clock)
const tick=(db,at,args={})=>db.tick({mode:'paper',at,...args})
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const sql=statement=>{
  const db=new DatabaseSync(file)
  try { db.exec(statement) } finally { db.close() }
}
s.test('strict as-of, no database creation, no live/test/foreign evidence',()=>{
  for(const t of ['2026-12-14T16:01','2026-12-14T08:01Z','2026-12-14T16:00:01+08:00','2026-02-30T00:00+08:00','2026-12-14T16:03+08:00']) assert.throws(()=>check(t),/截止/)
  assert.throws(()=>check(),/不可用/)
  assert.equal(existsSync(file),false)
  for(const args of [{testClock:true},{holidays:{HK:['2026-12-24']}},{identity:()=>[paper,'2026-12-02T00:00Z']},{markets:['US']}]) {
    const db=store(args);tick(db,close-20000);db.close()
  }
  const db=store();tick(db,close-20000,{mode:'broker-paper'});db.close()
  assert.throws(()=>check(),/无匹配/)
})
s.test('read-only fixed cutoff matches active projection, retains mixed failures and never discloses ledger fields',()=>{
  const db=store()
  tick(db,close-15000);tick(db,close,{unavailable:true});tick(db,close+10,{invalid:1});tick(db,close+30000,{unavailable:true})
  const ref=db.read('paper',close+60000).day
  tick(db,close+60000);db.close()
  const bytes=readFileSync(file), receipt=check()
  assert.deepEqual(Object.keys(receipt),['schema','mode','timeZone','unit','dayRowsSha256','day','week','sha256'])
  assert.deepEqual([receipt.schema,receipt.mode,receipt.timeZone,receipt.unit],[1,'paper','Asia/Shanghai','completed-minute'])
  assert.deepEqual(receipt.day,ref);assert.deepEqual(receipt.week,ref)
  assert.deepEqual(receipt.day.markets[0].phases.post,{minutes:1,checked:1,missing:0,failed:1,flagged:1})
  assert.doesNotMatch(JSON.stringify(receipt),/private|sqlite|createdAt|note|orders/)
  assert.match(receipt.sha256,/^[0-9a-f]{64}$/)
  const row=(t,last,stamp,failed,flagged)=>({m:Math.floor(t/60000),first:t,last,stamp,failed,flagged})
  assert.equal(receipt.dayRowsSha256,hash([row(close-15000,close-15000,close-15000,0,0),row(close+10,close+10,close+30000,1,1)]))
  assert.deepEqual(check(end,now,receipt.sha256),receipt)
  assert.throws(()=>check(end,now,'0'.repeat(64)),/不符/)
  assert.deepEqual(readFileSync(file),bytes);assert.equal(readFileSync(paper,'utf8'),content)
})
s.test('cutoff ignores later samples; midnight and Monday include the preceding day and retain one recovery anchor',()=>{
  const first=check(), db=store(), monday=Date.parse('2026-12-21T00:00+08:00')
  tick(db,close+90000);tick(db,monday-60000);tick(db,monday);db.close()
  assert.deepEqual(check(end,monday),first)
  const full=check('2026-12-21T00:00+08:00',monday)
  assert.deepEqual([full.day.elapsed,full.week.elapsed,full.day.checked,full.week.checked],[1440,10080,1,4])
  assert.equal(full.day.interruptions,1)
  const next=check('2026-12-21T00:01+08:00',monday+60000)
  assert.deepEqual([next.day.elapsed,next.week.checked,next.week.interruptions],[1,1,0])
  assert.throws(()=>check(end,monday+7*86400000),/保留/)
})
s.test('prior-week anchor survives pruning and the receipt still binds the last successful timestamp',()=>{
  const file=join(root,'anchor.sqlite'), monday=Date.parse('2026-12-21T00:00+08:00')
  const db=store({file})
  tick(db,close-7*86400000);tick(db,close-6*86400000);tick(db,close)
  const before=checkPaperWatch([paper,file,end],now)
  assert.equal(before.week.interruptions,1)
  tick(db,monday);db.close()
  assert.deepEqual(checkPaperWatch([paper,file,end,before.sha256],monday),before)
  const editor=new DatabaseSync(file)
  try {editor.prepare('DELETE FROM minutes WHERE stamp<?').run(close)} finally {editor.close()}
  assert.throws(()=>checkPaperWatch([paper,file,end,before.sha256],monday),/不符/)
})
const script=fileURLToPath(new URL('../../scripts/check-paper-watch.mjs',import.meta.url))
const cli=(...args)=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',windowsHide:true})
s.test('CLI outputs machine-readable results and suppresses inputs and conclusions on failure',()=>{
  const stamp=Math.floor(Date.now()/60000)*60000-60000, until=new Date(stamp+480*60000).toISOString().slice(0,16)+'+08:00'
  const sample=join(root,'cli.sqlite'), db=store({file:sample})
  tick(db,stamp-1000);db.close()
  const res=cli(paper,sample,until)
  assert.equal(res.status,0,res.stderr)
  const digest=JSON.parse(res.stdout).sha256
  assert.match(digest,/^[a-f0-9]{64}$/)
  assert.equal(cli(paper,sample,until,digest).status,0)
  for(const err of [cli(paper,sample,until,'0'.repeat(64)),cli(paper,join(root,'no-file.sqlite'),until)]) {
    assert.equal(err.status,1);assert.equal(err.stdout,'')
    assert.doesNotMatch(err.stderr,/private|no-file|lb-watch-read|sha256/)
  }
})
s.test('WAL and exclusive writer are unavailable without journal creation or repair',()=>{
  const wal=join(root,'wal.sqlite'), db=new DatabaseSync(wal)
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE sample(id INTEGER)');db.close()
  assert.throws(()=>checkPaperWatch([paper,wal,end],now),/不可用/)
  assert.equal(existsSync(`${wal}-shm`),false);assert.equal(existsSync(`${wal}-wal`),false)
  const writer=new DatabaseSync(file)
  try {writer.exec('BEGIN EXCLUSIVE');assert.throws(()=>check(end,Date.parse('2026-12-21T00:02+08:00')),/不可用/)} finally {writer.close()}
})
s.test('edits within the cutoff change the receipt; invalid rows and nonmatching books cannot be reused',()=>{
  const clock=Date.parse('2026-12-21T00:02+08:00'), original=check(end,clock)
  sql(`UPDATE minutes SET first=first-1 WHERE stamp=${close-15000}`)
  assert.throws(()=>check(end,clock,original.sha256),/不符/)
  writeFileSync(paper,content.replace('12-01','12-03'))
  assert.throws(()=>check(end,clock),/无匹配/)
  writeFileSync(paper,content)
  sql('PRAGMA ignore_check_constraints=ON; UPDATE minutes SET flagged=9')
  const bytes=readFileSync(file)
  assert.throws(()=>check(end,clock),/不可用/)
  assert.deepEqual(readFileSync(file),bytes)
})
const minute=60000
function fixture(name, samples) {
  const path=join(root,`${name}.sqlite`), db=store({file:path})
  try { for(const [at,args] of samples) tick(db,at,args) } finally { db.close() }
  return cutoff=>checkPaperWatch([paper,path,cutoff],Date.parse(cutoff))
}
s.test('HK close uses completed minutes only: 15:59, 16:00 and 16:01',()=>{
  const read=fixture('completed',[[close-2*minute],[close-15000],[close+485]])
  for(const [time,status,interval] of [['15:59','pending',null],['16:00','pending',null],['16:01','paired',15485]]) {
    const receipt=read(`2026-12-14T${time}+08:00`), original=structuredClone(receipt)
    const result=hkCloseSummary(receipt)
    assert.deepEqual([result.close.status,result.close.intervalMs,result.sourceSha256],[status,interval,original.sha256])
    const n=interval===null?0:1
    assert.deepEqual(result.post,{minutes:n,checked:n,missing:0,failed:0,flagged:0})
    if (!n) assert.match(result.summary,/尚不能判定收盘.*盘后暂无已结束/)
    assert.deepEqual(receipt,original)
  }
})
s.test('HK close at Saturday midnight belongs to Friday; Saturday has no close',()=>{
  const friday=close+4*86400000, read=fixture('weekend',[[friday-1],[friday+1]])
  for(const [time,date,status] of [['00:00','2026-12-18','paired'],['16:30','2026-12-19','not-scheduled']]) {
    const cutoff=`2026-12-19T${time}+08:00`, result=hkCloseSummary(read(cutoff))
    assert.deepEqual([result.date,result.cutoff,result.close.status],[date,cutoff,status])
    if(status==='not-scheduled') {
      assert.deepEqual(result.open,{minutes:0,checked:0,missing:0,failed:0,flagged:0,longestGap:null})
      assert.match(result.summary,/无收盘安排/)
      assert.doesNotMatch(result.summary,/配对|100%/)
    }
  }
})
s.test('HK close last/first success: mixed risks survive both sides of the 60s threshold',()=>{
  for(const delta of [0,1]) {
    const receipt=fixture(`delay-${delta}`,[[close-59000,{invalid:1}],[close-40000],
      [close,{unavailable:true}],[close+20000+delta],[close+50000]])(end)
    const original=structuredClone(receipt)
    const result=hkCloseSummary(receipt)
    assert.deepEqual(result.close,{status:'paired',missing:null,intervalMs:60000+delta,
      delayed:delta===1,failed:true,flagged:true})
    assert.match(result.summary,delta ? /60001 毫秒，延迟/ : /60000 毫秒，未延迟/)
    assert.match(result.summary,/收盘相邻分钟出现读取失败、订单异常/)
    assert.doesNotMatch(result.summary,/账户正常/)
    assert.deepEqual([result.open.flagged,result.post.failed],[1,1])
    assert.deepEqual(receipt,original)
  }
})
s.test('HK close missing before/after/both cannot borrow 15:58 or 16:01',()=>{
  for(const missing of ['before','after','both']) {
    const samples=[[close-2*minute]]
    if(missing==='after') samples.push([close-1])
    samples.push([close,{unavailable:missing!=='before'}],[close+minute])
    const receipt=fixture(missing,samples)('2026-12-14T16:02+08:00')
    assert.deepEqual(hkCloseSummary(receipt).close,{status:'missing',missing,intervalMs:null,
      delayed:null,failed:missing!=='before',flagged:false})
    if(missing==='after') assert.deepEqual(hkCloseSummary(receipt).post,{minutes:2,checked:1,missing:1,failed:1,flagged:0})
  }
})
s.test('HK Tuesday ignores Monday totals; paired close and full post do not hide morning gap',()=>{
  const tuesday=close+86400000, samples=[[close-1,{invalid:1}],[close+2]]
  for(let i=-350;i<24;i++) samples.push([tuesday+i*minute+(i===-1?45000:485)])
  const cutoff='2026-12-15T16:24+08:00', receipt=fixture('tuesday',samples)(cutoff)
  assert.equal(receipt.week.markets[0].open,660)
  const {summary,...details}=hkCloseSummary(receipt)
  assert.deepEqual(details,{market:'HK',mode:'paper',date:'2026-12-15',cutoff,sourceSha256:receipt.sha256,
    close:{status:'paired',missing:null,intervalMs:15485,delayed:false,failed:false,flagged:false},
    open:{minutes:330,checked:290,missing:40,failed:0,flagged:0,longestGap:{
      from:'2026-12-15T09:30+08:00',until:'2026-12-15T10:10+08:00',minutes:40}},
    post:{minutes:24,checked:24,missing:0,failed:0,flagged:0}})
  assert.match(summary,/本地模拟 HK.*收盘已配对.*15485 毫秒，未延迟.*盘中 290\/330.*未核实 40 分钟.*09:30–10:10.*盘后 24\/24/)
  assert.doesNotMatch(summary,/全天完整|账户正常/)
})
s.test('HK rejects divergent date, interval, phase, counters and absent or conflicting transitions',()=>{
  const receipt=fixture('divergent',[[close-1],[close+1]])(end)
  for(const change of [p=>p.date='2026-12-13',p=>p.from=p.until,p=>p.phase='closed',p=>p.checked=0,
    p=>p.failed=1,p=>p.flagged=1,p=>p.boundary.intervalMs++,p=>delete p.boundary]) {
    const copy=structuredClone(receipt)
    change(copy.week.markets[0].periods.at(-1))
    assert.throws(()=>hkCloseSummary(copy),/证据不一致/)
  }
  for(const part of [receipt.day,receipt.week]) delete part.markets[0].periods.at(-1).boundary
  assert.throws(()=>hkCloseSummary(receipt),/证据不一致/)
})
s.test('CLI --hk-close replays the same digest; rejects bad evidence without output or writes',()=>{
  const stamp=Math.floor(Date.now()/minute)*minute-minute
  const stampAt=ms=>new Date(ms+480*minute).toISOString().slice(0,16)+'+08:00'
  const cutoff=stampAt(stamp), flag='--hk-close', sample=join(root,'local.sqlite')
  const other=join(root,'other.json'), test=join(root,'clock.sqlite'), bad=join(root,'broken.sqlite')
  writeFileSync(other,content);writeFileSync(bad,'private-note')
  for(const path of [sample,test]) {
    const db=store({file:path,testClock:path===test})
    tick(db,stamp-1000);db.close()
  }
  const snapshot=()=>readdirSync(root).sort().map(name=>[name,readFileSync(join(root,name))])
  const before=snapshot(), args=[paper,sample,cutoff], original=checkPaperWatch(args)
  const ok=res=>{
    assert.equal(res.status,0,res.stderr)
    assert.doesNotMatch(res.stdout,/private|sqlite|createdAt|orders|lb-watch-read/)
    return JSON.parse(res.stdout)
  }
  for(const extra of [[],[original.sha256]]) {
    const old=cli(...args,...extra)
    assert.deepEqual(ok(old),original)
    assert.equal(old.stdout.replaceAll('\r\n','\n'),JSON.stringify(original,null,2)+'\n')
    const summary=ok(cli(...args,...extra,flag))
    assert.equal(summary.sourceSha256,original.sha256)
    assert.deepEqual(summary,hkCloseSummary(original))
  }
  const reject=(res,reason)=>{
    assert.equal(res.status,1);assert.equal(res.stdout,'');assert.match(res.stderr,reason)
    assert.doesNotMatch(res.stderr,/private|lb-watch-read|\.sqlite|\.json|[a-f0-9]{64}/i)
  }
  for(const [input,reason] of [
    [[...args,flag,flag],/用法/],[[...args,flag,original.sha256],/用法/],[[...args,original.sha256,flag,flag],/用法/],
    [[...args,'0'.repeat(64),flag],/指纹不符/],[[other,sample,cutoff,flag],/无匹配/],
    [[paper,test,cutoff,flag],/无匹配/],[[paper,bad,cutoff,flag],/不可用/],
    [[paper,join(root,'absent.sqlite'),cutoff,flag],/不可用/],
    [[paper,sample,stampAt(stamp+86400000),flag],/截止/],
    [[paper,sample,stampAt(stamp-21*86400000),flag],/保留/],
  ]) reject(cli(...input),reason)
  // Fault injection in a separate process: corrupt only the weekly projection
  // after the real query. No option in the production CLI can supply a receipt.
  const fault=`import {registerHooks} from 'node:module';registerHooks({load(url,ctx,next){
    if(!url.endsWith('/lib/watch-history.js')) return next(url,ctx);
    const source='import {paperWatchReceipt as read} from "./watch-history.js?original";'+
      'export function paperWatchReceipt(...args){const r=read(...args);'+
      'r.week.markets.find(m=>m.market==="HK").periods.at(-1).checked++; return r}'
    return {format:'module',shortCircuit:true,source}
  }})`
  const preload='data:text/javascript;base64,'+Buffer.from(fault).toString('base64')
  reject(spawnSync(process.execPath,['--import',preload,script,...args,flag],{encoding:'utf8',windowsHide:true}),/证据不一致/)
  assert.deepEqual(snapshot(),before)
})
// Week verification is projected only from the already-verified receipt.
// The expected numbers below are derived by hand from the default HK calendar.
const dayStart = text => Date.parse(`${text}T00:00+08:00`)
const openMinutes = () => [...Array(150)].map((_,i)=>570+i).concat([...Array(180)].map((_,i)=>780+i))
const weekRead=(path,cutoff,clock=Date.parse(cutoff))=>
  checkPaperWatch([paper,path,cutoff,'--hk-week'],clock)
const weekFixture=(name,samples)=>{
  const path=join(root,`${name}.sqlite`), db=store({file:path})
  try { for(const [at,args] of samples) tick(db,at,args) } finally { db.close() }
  return (cutoff,clock)=>weekRead(path,cutoff,clock)
}
s.test('W2 week boundaries follow natural minutes: Friday is not ended and Monday midnight is seven days',()=>{
  const samples=[]
  for(const day of ['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18']) {
    for(const m of openMinutes()) samples.push([dayStart(day)+5000+m*minute])
  }
  samples.push([dayStart('2026-12-21')+10000])
  const read=weekFixture('w2',samples)
  const friday=read('2026-12-18T16:01+08:00')
  assert.deepEqual(Object.keys(friday),['mode','market','calendar','timeZone','start','cutoff',
    'weekEnded','sourceSha256','days','phases','longestOpenGap','boundaries','recovery','summary'])
  assert.deepEqual([friday.mode,friday.market,friday.calendar,friday.timeZone],['paper','HK','default','Asia/Shanghai'])
  assert.deepEqual([friday.start,friday.cutoff,friday.weekEnded],['2026-12-14','2026-12-18T16:01+08:00',false])
  assert.deepEqual(friday.days.map(d=>d.date),['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18'])
  assert.deepEqual(friday.phases.open,{minutes:1650,checked:1650,missing:0,failed:0,flagged:0})
  assert.equal(friday.phases.pre.minutes,2850)
  assert.equal(friday.phases.closed,undefined)
  assert.equal(friday.days[4].phases.post.minutes,1)
  assert.equal(friday.longestOpenGap,null)
  assert.equal(friday.boundaries.total,20)
  assert.match(friday.summary,/周未结束/)
  assert.doesNotMatch(friday.summary,/周已结束/)
  const ended=read('2026-12-21T00:00+08:00')
  assert.deepEqual([ended.start,ended.cutoff,ended.weekEnded],['2026-12-14','2026-12-21T00:00+08:00',true])
  assert.deepEqual(ended.days.map(d=>d.date),['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18','2026-12-19','2026-12-20'])
  assert.deepEqual(ended.phases.open,{minutes:1650,checked:1650,missing:0,failed:0,flagged:0})
  assert.deepEqual(ended.phases.closed,{minutes:2880,checked:0,missing:2880,failed:0,flagged:0})
  assert.deepEqual(ended.days[5].phases,{closed:{minutes:1440,checked:0,missing:1440,failed:0,flagged:0}})
  assert.equal(Object.values(ended.phases).reduce((sum,p)=>sum+p.minutes,0),10080)
  const next=read('2026-12-21T00:01+08:00')
  assert.deepEqual([next.start,next.cutoff,next.weekEnded],['2026-12-21','2026-12-21T00:01+08:00',false])
  assert.deepEqual(next.days.map(d=>d.date),['2026-12-21'])
  assert.deepEqual(next.phases.pre,{minutes:1,checked:1,missing:0,failed:0,flagged:0})
  assert.equal(next.phases.open,undefined)
  assert.match(next.summary,/盘中尚无已结束的分钟/)
  assert.doesNotMatch(next.summary,/0\/0/)
})
s.test('W3 per-day phase evidence: 40-minute gap, mixed failures and an empty day keep their calendar',()=>{
  const missing=new Set(openMinutes().filter(m=>m>=570&&m<610).map(m=>`2026-12-14 ${m}`))
  const samples=[]
  for(const day of ['2026-12-14','2026-12-15']) {
    for(const m of openMinutes()) if(!missing.has(`${day} ${m}`)) samples.push([dayStart(day)+5000+m*minute])
  }
  const read=weekFixture('w3-gap',samples)
  const r=read('2026-12-15T16:01+08:00')
  assert.deepEqual(r.days[0].phases.open,{minutes:330,checked:290,missing:40,failed:0,flagged:0})
  assert.deepEqual(r.days[1].phases.open,{minutes:330,checked:330,missing:0,failed:0,flagged:0})
  assert.deepEqual(r.phases.open,{minutes:660,checked:620,missing:40,failed:0,flagged:0})
  assert.deepEqual(r.longestOpenGap,{from:'2026-12-14T09:30+08:00',until:'2026-12-14T10:10+08:00',minutes:40})
  const base=dayStart('2026-12-14'), mixedSamples=[
    [base+570*minute+1000],[base+570*minute+6000,{unavailable:true}],[base+570*minute+11000,{invalid:1}]]
  for(const m of openMinutes()) if(m!==570&&m!==719&&m!==780) mixedSamples.push([base+5000+m*minute])
  const mixed=weekFixture('w3-mixed',mixedSamples)
  const m=mixed('2026-12-14T16:01+08:00')
  assert.deepEqual(m.days[0].phases.open,{minutes:330,checked:328,missing:2,failed:1,flagged:1})
  assert.deepEqual(m.days[0].phases.break,{minutes:60,checked:0,missing:60,failed:0,flagged:0})
  assert.deepEqual(m.longestOpenGap,{from:'2026-12-14T11:59+08:00',until:'2026-12-14T12:00+08:00',minutes:1})
  const empty=weekFixture('w3-empty',[[dayStart('2026-12-14')+5000+570*minute]])
  const e=empty('2026-12-15T16:01+08:00')
  assert.equal(e.days[0].phases.open.checked,1)
  assert.deepEqual(e.days[1].phases.open,{minutes:330,checked:0,missing:330,failed:0,flagged:0})
  assert.equal(e.days[1].date,'2026-12-15')
})
s.test('W3 rejects divergent source, day/week evidence, segments, counts, transitions and gap ranges',()=>{
  const missing=new Set(openMinutes().filter(m=>m>=570&&m<610).map(m=>`2026-12-14 ${m}`))
  const samples=[]
  for(const day of ['2026-12-14','2026-12-15']) {
    for(const m of openMinutes()) if(!missing.has(`${day} ${m}`)) samples.push([dayStart(day)+5000+m*minute])
  }
  const path=join(root,'w3-reject.sqlite'), db=store({file:path})
  try { for(const [at] of samples) tick(db,at) } finally { db.close() }
  const cutoff='2026-12-15T16:01+08:00', base=checkPaperWatch([paper,path,cutoff],Date.parse(cutoff))
  const weekItem=r=>r.week.markets.find(item=>item.market==='HK')
  const dayItem=r=>r.day.markets.find(item=>item.market==='HK')
  const cases=[
    ['source mode',r=>{r.mode='broker-paper'}],
    ['source fingerprint',r=>{r.sha256='xyz'}],
    ['time zone',r=>{r.timeZone='UTC'}],
    ['day end differs from week',r=>{r.day.until='2026-12-15T07:59:00.000Z'}],
    ['day evidence diverges',r=>{dayItem(r).periods[0].checked++}],
    ['date order',r=>{const p=weekItem(r).periods;[p[0],p[1]]=[p[1],p[0]]}],
    ['missing segment',r=>{weekItem(r).periods.pop()}],
    ['duplicate segment',r=>{const p=weekItem(r).periods;p.push(structuredClone(p.at(-1)))}],
    ['period count',r=>{weekItem(r).periods[0].checked++}],
    ['phase aggregate',r=>{weekItem(r).phases.open.checked++}],
    ['day total',r=>{r.day.checked++}],
    ['week total',r=>{r.week.checked++}],
    ['boundary counter',r=>{weekItem(r).boundaries.paired++}],
    ['gap length',r=>{weekItem(r).longestGap.minutes++}],
    ['gap outside open',r=>{weekItem(r).longestGap.from='2026-12-14T01:00:00.000Z'}],
    ['gap crosses lunch',r=>{const g=weekItem(r).longestGap;g.until='2026-12-14T05:00:00.000Z';g.minutes=210}],
    ['gap hidden',r=>{weekItem(r).longestGap=null}],
  ]
  assert.deepEqual(hkWeekSummary(structuredClone(base)),weekRead(path,cutoff))
  for(const [name,mutate] of cases) {
    const copy=structuredClone(base);mutate(copy)
    assert.throws(()=>hkWeekSummary(copy),/证据不一致/,name)
  }
})
s.test('W4 switch kinds wait for the later minute and keep their own adjacent evidence',()=>{
  const day='2026-12-14', start=dayStart(day), at=m=>start+m*minute
  const minutes={open:570,break:720,resume:780,close:960}
  const write=(name,samples)=>{
    const path=join(root,`${name}.sqlite`), db=store({file:path})
    try { for(const [t,args] of samples) tick(db,t,args) } finally { db.close() }
    return path
  }
  const read=(path,m)=>weekRead(path,`${day}T${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}+08:00`)
  const edges=(shot,kind)=>shot.days[0].boundaries.filter(edge=>edge.kind===kind)
  for(const [kind,m] of Object.entries(minutes)) {
    const label=`${kind} ${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`
    const atText=`${day}T${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}+08:00`
    const pair=write(`w4-${kind}-pair`,[[at(m-1)],[at(m)]])
    assert.deepEqual(edges(read(pair,m),kind),[],`${label} waits for the later minute`)
    assert.deepEqual(edges(read(pair,m+1),kind),[{kind,at:atText,missing:null,intervalMs:60000,
      failed:false,flagged:false,delayed:false}],label)
    const late=write(`w4-${kind}-late`,[[at(m-1)],[at(m)+1]])
    assert.deepEqual(edges(read(late,m+1),kind),[{kind,at:atText,missing:null,intervalMs:60001,
      failed:false,flagged:false,delayed:true}],`${label} strict threshold`)
    const rightOnly=write(`w4-${kind}-right`,[[at(m)]])
    assert.deepEqual(edges(read(rightOnly,m+1),kind),[{kind,at:atText,missing:'before',intervalMs:null,
      failed:false,flagged:false,delayed:null}],`${label} before`)
    const leftOnly=write(`w4-${kind}-left`,[[at(m-1)]])
    assert.deepEqual(edges(read(leftOnly,m+1),kind),[{kind,at:atText,missing:'after',intervalMs:null,
      failed:false,flagged:false,delayed:null}],`${label} after`)
    const neither=write(`w4-${kind}-none`,[[at(0)+5000]])
    assert.deepEqual(edges(read(neither,m+1),kind),[{kind,at:atText,missing:'both',intervalMs:null,
      failed:false,flagged:false,delayed:null}],`${label} both`)
    const mixed=write(`w4-${kind}-risk`,[[at(m-1)+1000,{overdue:1}],[at(m)+1000,{unavailable:true}]])
    assert.deepEqual(edges(read(mixed,m+1),kind),[{kind,at:atText,missing:'after',intervalMs:null,
      failed:true,flagged:true,delayed:null}],`${label} mixed risks`)
  }
})
s.test('W4 full default week has 20 switches; misplaced kinds, counters, intervals and issue fields are rejected',()=>{
  const samples=[]
  for(const day of ['2026-12-14','2026-12-15','2026-12-16','2026-12-17','2026-12-18']) {
    for(const m of openMinutes()) samples.push([dayStart(day)+5000+m*minute])
  }
  const read=weekFixture('w4-week',samples), ended=read('2026-12-21T00:00+08:00')
  assert.deepEqual(ended.boundaries,{total:20,paired:0,missing:20,delayed:0,failed:0,flagged:0})
  assert.deepEqual(ended.days.reduce((sum,day)=>sum+day.boundaries.length,0),20)
  for(const day of ended.days.slice(0,5)) assert.deepEqual(day.boundaries.map(edge=>edge.kind),['open','break','resume','close'])
  for(const day of ended.days.slice(5)) assert.deepEqual(day.boundaries,[])
  const path=join(root,'w4-raw.sqlite'), db=store({file:path}), base=dayStart('2026-12-14')
  const ticks=[570,720,780,960].flatMap(m=>[[base+(m-1)*minute],[base+m*minute]])
  try { for(const [t] of ticks) tick(db,t) } finally { db.close() }
  const cutoff='2026-12-14T16:01+08:00', receipt=checkPaperWatch([paper,path,cutoff],Date.parse(cutoff))
  const hk=r=>r.week.markets.find(item=>item.market==='HK')
  const edgePeriod=(r,kind)=>hk(r).periods.find(period=>period.boundary?.kind===kind)
  assert.deepEqual(hkWeekSummary(structuredClone(receipt)).boundaries,{total:4,paired:4,missing:0,delayed:0,failed:0,flagged:0})
  const cases=[
    ['misplaced kind',r=>{edgePeriod(r,'break').boundary.kind='resume'}],
    ['boundary not at minute',r=>{edgePeriod(r,'open').boundary.at='2026-12-14T01:30:00.001Z'}],
    ['removed boundary',r=>{delete edgePeriod(r,'close').boundary}],
    ['unexpected boundary',r=>{const p=hk(r).periods[0];p.boundary={kind:'open',at:p.from,missing:'before',intervalMs:null,failed:false,flagged:false}}],
    ['missing side with interval',r=>{Object.assign(edgePeriod(r,'open').boundary,{missing:'before',intervalMs:60000})}],
    ['paired interval out of range',r=>{edgePeriod(r,'open').boundary.intervalMs=120000}],
    ['boolean failure',r=>{edgePeriod(r,'open').boundary.failed=1}],
    ['total counter',r=>{hk(r).boundaries.total--}],
    ['paired counter',r=>{hk(r).boundaries.paired++}],
    ['missing counter',r=>{Object.assign(hk(r).boundaries,{missing:1})}],
    ['delayed counter',r=>{hk(r).boundaries.delayed++}],
    ['failed counter',r=>{Object.assign(hk(r).boundaries,{failed:1})}],
    ['flagged counter',r=>{Object.assign(hk(r).boundaries,{flagged:1})}],
    ['last edge',r=>{hk(r).boundaries.last=null}],
    ['last issue',r=>{hk(r).boundaries.lastIssue=hk(r).boundaries.last}],
  ]
  for(const [name,mutate] of cases) {
    const copy=structuredClone(receipt);mutate(copy)
    assert.throws(()=>hkWeekSummary(copy),/证据不一致/,name)
  }
})
s.test('W5 recovery uses a prior-week anchor without changing current coverage',()=>{
  const day='2026-12-14', start=dayStart(day)
  const write=(name,samples)=>{
    const path=join(root,`${name}.sqlite`), db=store({file:path})
    try { for(const at of samples) tick(db,at) } finally { db.close() }
    return path
  }
  const current=[start+570*minute+5000]
  const anchor=write('w5-anchor',[dayStart('2026-12-11')+10*60*minute+5000,...current])
  const plain=write('w5-plain',current)
  const cutoff='2026-12-14T10:00+08:00'
  const withAnchor=weekRead(anchor,cutoff), without=weekRead(plain,cutoff)
  assert.deepEqual(withAnchor.days,without.days)
  assert.deepEqual(withAnchor.phases,without.phases)
  assert.deepEqual(withAnchor.recovery,{interruptions:1,lastRecovery:{
    before:'2026-12-11T10:00:05.000+08:00',after:'2026-12-14T09:30:05.000+08:00'}})
  assert.deepEqual(without.recovery,{interruptions:0,lastRecovery:null})
  assert.match(withAnchor.summary,/全时段恢复记录 1 次；最近一次 2026-12-11T10:00:05\.000\+08:00 至 2026-12-14T09:30:05\.000\+08:00/)
  assert.match(without.summary,/全时段恢复记录 0 次；无恢复记录不代表检查一直进行/)
  assert.doesNotMatch(without.summary,/最近一次/)
})
s.test('W5 repeated recoveries keep the latest pair and out-of-range times are rejected',()=>{
  const start=dayStart('2026-12-14')
  const samples=[start+570*minute+5000,start+571*minute+5000,start+575*minute+5000,start+600*minute+5000]
  const path=join(root,'w5-repeat.sqlite'), db=store({file:path})
  try { for(const at of samples) tick(db,at) } finally { db.close() }
  const cutoff='2026-12-14T10:01+08:00'
  const shot=weekRead(path,cutoff)
  assert.deepEqual(shot.recovery,{interruptions:2,lastRecovery:{
    before:'2026-12-14T09:35:05.000+08:00',after:'2026-12-14T10:00:05.000+08:00'}})
  assert.match(shot.summary,/全时段恢复记录 2 次；最近一次 2026-12-14T09:35:05\.000\+08:00 至 2026-12-14T10:00:05\.000\+08:00/)
  const receipt=checkPaperWatch([paper,path,cutoff],Date.parse(cutoff))
  assert.deepEqual(hkWeekSummary(structuredClone(receipt)),shot)
  const earliest=Date.parse('2026-12-07T00:00+08:00'), startMs=Date.parse('2026-12-14T00:00+08:00')
  const cases=[
    ['zero count with recovery',r=>{r.week.interruptions=0}],
    ['recovery hidden',r=>{r.week.lastRecovery=null}],
    ['negative count',r=>{r.week.interruptions=-1}],
    ['fractional count',r=>{r.week.interruptions=1.5}],
    ['time not integer',r=>{r.week.lastRecovery.before=1.5}],
    ['too short',r=>{r.week.lastRecovery.after=r.week.lastRecovery.before+60000}],
    ['before too early',r=>{r.week.lastRecovery.before=earliest-1}],
    ['after before start',r=>{r.week.lastRecovery.after=startMs-1;r.week.lastRecovery.before=startMs-120000}],
    ['after at end',r=>{r.week.lastRecovery.after=Date.parse(cutoff)}],
  ]
  for(const [name,mutate] of cases) {
    const copy=structuredClone(receipt);mutate(copy)
    assert.throws(()=>hkWeekSummary(copy),/证据不一致/,name)
  }
})
s.test('W2-W5 Chinese summary reports missing days, issues and recovery without safety claims',()=>{
  const build=(name,ticks)=>{
    const path=join(root,`${name}.sqlite`), db=store({file:path})
    try { for(const [at,args] of ticks) tick(db,at,args) } finally { db.close() }
    return path
  }
  const early=weekRead(build('w5-open',[[dayStart('2026-12-21')+10000]]),'2026-12-21T00:01+08:00')
  assert.equal(early.weekEnded,false)
  assert.match(early.summary,/周未结束/)
  assert.match(early.summary,/盘中尚无已结束的分钟/)
  assert.doesNotMatch(early.summary,/0\/0/)
  const gapMinutes=new Set(openMinutes().filter(m=>m>=570&&m<610).map(m=>`2026-12-14 ${m}`))
  const gapTicks=[]
  for(const day of ['2026-12-14','2026-12-15']) {
    for(const m of openMinutes()) if(!gapMinutes.has(`${day} ${m}`)) gapTicks.push([dayStart(day)+5000+m*minute])
  }
  const missing=weekRead(build('w5-gap',gapTicks),'2026-12-15T16:01+08:00')
  assert.match(missing.summary,/周未结束/)
  assert.match(missing.summary,/未核实 40 分钟/)
  assert.match(missing.summary,/未核实日期：2026-12-14 40 分钟/)
  assert.match(missing.summary,/最长缺口 2026-12-14 09:30–10:10（北京时间，不含结束时刻），共 40 分钟/)
  const start=dayStart('2026-12-14'), events=[]
  for(let m=0;m<10080;m++) events.push([start+m*minute+(m===569?1000:5000)])
  events.push([start+600*minute+6000,{unavailable:true}])
  events.push([start+2040*minute+6000,{invalid:1}])
  events.sort((a,b)=>a[0]-b[0])
  const full=weekRead(build('w5-full',events),'2026-12-21T00:00+08:00')
  assert.equal(full.weekEnded,true)
  assert.deepEqual(full.phases.open,{minutes:1650,checked:1650,missing:0,failed:1,flagged:1})
  assert.deepEqual(full.longestOpenGap,null)
  assert.deepEqual(full.boundaries,{total:20,paired:20,missing:0,delayed:1,failed:0,flagged:0})
  assert.match(full.summary,/周已结束/)
  assert.match(full.summary,/盘中检查 1650\/1650 分钟，未核实 0 分钟；无盘中缺口/)
  assert.match(full.summary,/盘前 2850\/2850（0）/)
  assert.match(full.summary,/休市 2880\/2880（0）/)
  assert.match(full.summary,/读取失败 1 分钟（首次 2026-12-14）/)
  assert.match(full.summary,/订单异常 1 分钟（首次 2026-12-15）/)
  assert.match(full.summary,/延迟 1 次（首次 2026-12-14）/)
  assert.match(full.summary,/全时段恢复记录 \d+ 次/)
  assert.match(full.summary,/无恢复记录不代表检查一直进行/)
  assert.doesNotMatch(full.summary,/安全|盈利|收益|通过|0\/0/)
})
s.test('W1 original CLI replays default, week and close receipts with one fingerprint and ignores later records',()=>{
  const stamp=Math.floor(Date.now()/minute)*minute-minute
  const stampAt=ms=>new Date(ms+480*minute).toISOString().slice(0,16)+'+08:00'
  const cutoff=stampAt(stamp), sample=join(root,'w1.sqlite'), db=store({file:sample})
  tick(db,stamp-1000);db.close()
  const args=[paper,sample,cutoff]
  const listing=()=>readdirSync(root).sort()
  const readBytes=()=>({paper:readFileSync(paper),sample:readFileSync(sample)})
  const ok=res=>{
    assert.equal(res.status,0,res.stderr)
    assert.doesNotMatch(res.stdout,/private|sqlite|createdAt|orders|lb-watch-read/)
    assert.equal(res.stdout.replaceAll('\r\n','\n'),JSON.stringify(JSON.parse(res.stdout),null,2)+'\n')
    return JSON.parse(res.stdout)
  }
  const beforeListing=listing(), beforeBytes=readBytes()
  const original=ok(cli(...args))
  const week=ok(cli(...args,original.sha256,'--hk-week'))
  const close=ok(cli(...args,original.sha256,'--hk-close'))
  assert.deepEqual(Object.keys(original),['schema','mode','timeZone','unit','dayRowsSha256','day','week','sha256'])
  assert.deepEqual(Object.keys(week),['mode','market','calendar','timeZone','start','cutoff',
    'weekEnded','sourceSha256','days','phases','longestOpenGap','boundaries','recovery','summary'])
  assert.deepEqual(Object.keys(close),['market','mode','date','cutoff','sourceSha256','close','open','post','summary'])
  assert.match(original.sha256,/^[a-f0-9]{64}$/)
  assert.equal(original.mode,'paper')
  assert.deepEqual([week.mode,week.market,week.calendar,week.timeZone],['paper','HK','default','Asia/Shanghai'])
  assert.equal(week.sourceSha256,original.sha256)
  assert.equal(close.sourceSha256,original.sha256)
  assert.equal(week.cutoff,cutoff)
  assert.match(week.summary,/本地模拟 HK 周检查复核/)
  assert.match(week.summary,/周(已结束|未结束)/)
  assert.match(week.summary,/北京时间/)
  assert.match(close.summary,/本地模拟 HK 订单检查/)
  assert.match(close.summary,/北京时间/)
  assert.deepEqual(week,hkWeekSummary(original))
  assert.deepEqual(close,hkCloseSummary(original))
  assert.deepEqual(ok(cli(...args,original.sha256)),original)
  assert.deepEqual(listing(),beforeListing)
  assert.deepEqual(readBytes(),beforeBytes)
  const append=store({file:sample}); tick(append,stamp+minute); append.close()
  const afterListing=listing(), afterBytes=readBytes()
  const repeat=ok(cli(...args,original.sha256,'--hk-week'))
  assert.deepEqual(repeat,week)
  assert.deepEqual(ok(cli(...args,original.sha256)),original)
  assert.deepEqual(ok(cli(...args,original.sha256,'--hk-close')),close)
  assert.deepEqual(listing(),afterListing)
  assert.deepEqual(readBytes(),afterBytes)
})
s.test('W3 CLI rejects mixed, displaced, repeated, future, expired and contradictory week requests without output or writes',()=>{
  const stamp=Math.floor(Date.now()/minute)*minute-minute
  const stampAt=ms=>new Date(ms+480*minute).toISOString().slice(0,16)+'+08:00'
  const cutoff=stampAt(stamp), args=[paper,join(root,'w1-reject.sqlite'),cutoff]
  const sample=args[1], other=join(root,'w1-other.json'), clock=join(root,'w1-clock.sqlite'), bad=join(root,'w1-broken.sqlite')
  writeFileSync(other,content);writeFileSync(bad,'private-note')
  const sampleDb=store({file:sample});tick(sampleDb,stamp-1000);sampleDb.close()
  const clockDb=store({file:clock,testClock:true});tick(clockDb,stamp-1000);clockDb.close()
  const base=cli(...args)
  assert.equal(base.status,0,base.stderr)
  const original=JSON.parse(base.stdout)
  const snapshot=()=>[readdirSync(root).sort(),readFileSync(paper),readFileSync(sample),readFileSync(other),readFileSync(bad)]
  const reject=(input,reason)=>{
    const before=snapshot(), res=cli(...input)
    assert.equal(res.status,1)
    assert.equal(res.stdout,'')
    assert.match(res.stderr,reason)
    assert.doesNotMatch(res.stderr,/private|lb-watch-read|\.sqlite|\.json|[a-f0-9]{64}/i)
    assert.deepEqual(snapshot(),before)
  }
  for(const [name,input,reason] of [
    ['mixed close then week',[...args,'--hk-close','--hk-week'],/用法/],
    ['mixed week then close',[...args,'--hk-week','--hk-close'],/用法/],
    ['flag before cutoff',[paper,sample,'--hk-week',cutoff],/用法/],
    ['flag after expected hash',[...args,'--hk-week',original.sha256],/用法/],
    ['repeated after expected hash',[...args,original.sha256,'--hk-week','--hk-week'],/用法/],
    ['repeated after cutoff',[...args,'--hk-week','--hk-week'],/用法/],
    ['wrong expected hash',[...args,'0'.repeat(64),'--hk-week'],/指纹不符/],
    ['other ledger',[other,sample,cutoff,original.sha256,'--hk-week'],/无匹配/],
    ['test clock database',[paper,clock,cutoff,original.sha256,'--hk-week'],/无匹配/],
    ['future cutoff',[paper,sample,stampAt(stamp+86400000),original.sha256,'--hk-week'],/截止/],
    ['outside retention',[paper,sample,stampAt(stamp-21*86400000),original.sha256,'--hk-week'],/保留/],
    ['missing database',[paper,join(root,'w1-absent.sqlite'),cutoff,original.sha256,'--hk-week'],/不可用/],
    ['broken database',[paper,bad,cutoff,original.sha256,'--hk-week'],/不可用/],
  ]) reject(input,reason)
  const fault=`import {registerHooks} from 'node:module';registerHooks({load(url,ctx,next){
    if(!url.endsWith('/lib/watch-history.js')) return next(url,ctx);
    const source='import {paperWatchReceipt as read} from "./watch-history.js?original";'+
      'export function paperWatchReceipt(...args){const r=read(...args);'+
      'r.day.checked++; return r}'
    return {format:'module',shortCircuit:true,source}
  }})`
  const preload='data:text/javascript;base64,'+Buffer.from(fault).toString('base64')
  const before=snapshot()
  const broken=spawnSync(process.execPath,['--import',preload,script,...args,'--hk-week'],{encoding:'utf8',windowsHide:true})
  assert.equal(broken.status,1)
  assert.equal(broken.stdout,'')
  assert.match(broken.stderr,/港股周复核证据不一致；未核实/)
  assert.doesNotMatch(broken.stderr,/private|lb-watch-read|\.sqlite|\.json|[a-f0-9]{64}/i)
  assert.deepEqual(snapshot(),before)
})
const r1Attempts=['09:29','09:30','10:00','14:00'].map(t=>Number(t.slice(0,2))*60+Number(t.slice(3)))
const r1Path=(name,firstFull,lastFull)=>{
  const path=join(root,`${name}.sqlite`), db=store({file:path}), samples=[]
  const add=(day,full)=>{
    const base=dayStart(day)
    if(full) for(const m of openMinutes()) samples.push(base+5000+m*minute)
    else for(const m of r1Attempts) samples.push(base+5000+m*minute)
  }
  add('2026-12-14',firstFull);add('2026-12-15',lastFull)
  try { for(const at of samples) tick(db,at) } finally { db.close() }
  return path
}
s.test('R1 legal week/day gap ties and single-day week longest gaps are accepted',()=>{
  const cutoff='2026-12-15T16:01+08:00', clock=Date.parse(cutoff)
  const raw=path=>checkPaperWatch([paper,path,cutoff],clock)
  const tiePath=r1Path('r1-tie',false,false), tie=raw(tiePath)
  const hk=item=>item.markets.find(row=>row.market==='HK')
  assert.equal(hk(tie.week).longestGap.minutes,119)
  assert.equal(hk(tie.day).longestGap.minutes,119)
  assert.deepEqual(hkWeekSummary(structuredClone(tie)),weekRead(tiePath,cutoff))
  assert.deepEqual(hkWeekSummary(structuredClone(tie)).longestOpenGap,
    {from:'2026-12-14T10:01+08:00',until:'2026-12-14T12:00+08:00',minutes:119})
  const earlier=hkWeekSummary(raw(r1Path('r1-earlier',false,true)))
  assert.deepEqual(earlier.longestOpenGap,
    {from:'2026-12-14T10:01+08:00',until:'2026-12-14T12:00+08:00',minutes:119})
  assert.deepEqual(earlier.days[1].phases.open,{minutes:330,checked:330,missing:0,failed:0,flagged:0})
  const last=hkWeekSummary(raw(r1Path('r1-last',true,false)))
  assert.deepEqual(last.longestOpenGap,
    {from:'2026-12-15T10:01+08:00',until:'2026-12-15T12:00+08:00',minutes:119})
  assert.equal(last.days[1].phases.open.checked,3)
  assert.deepEqual(hkWeekSummary(raw(r1Path('r1-none',true,true))).longestOpenGap,null)
})
s.test('R1 rejects shortened, misplaced and non-whole-minute week gaps',()=>{
  const cutoff='2026-12-15T16:01+08:00', clock=Date.parse(cutoff), path=r1Path('r1-bad-gap',false,false)
  const base=checkPaperWatch([paper,path,cutoff],clock)
  const hk=r=>r.week.markets.find(row=>row.market==='HK')
  const cases=[
    ['shortened to final minute',r=>{Object.assign(hk(r).longestGap,
      {from:'2026-12-15T07:59:00.000Z',until:'2026-12-15T08:00:00.000Z',minutes:1})}],
    ['equal length on wrong interval',r=>{Object.assign(hk(r).longestGap,
      {from:'2026-12-15T05:01:00.000Z',until:'2026-12-15T07:00:00.000Z',minutes:119})}],
    ['endpoints shifted one second',r=>{Object.assign(hk(r).longestGap,
      {from:'2026-12-14T02:00:59.000Z',until:'2026-12-14T03:59:59.000Z',minutes:119})}],
  ]
  assert.deepEqual(hkWeekSummary(structuredClone(base)),weekRead(path,cutoff))
  for(const [name,mutate] of cases) {
    const copy=structuredClone(base);mutate(copy)
    assert.throws(()=>hkWeekSummary(copy),/证据不一致/,name)
  }
})
s.test('R1 rejects a one-millisecond drift in a last-day non-final switch interval',()=>{
  const cutoff='2026-12-15T16:01+08:00', path=r1Path('r1-switch',false,false)
  const base=checkPaperWatch([paper,path,cutoff],Date.parse(cutoff))
  const dayItem=r=>r.day.markets.find(row=>row.market==='HK')
  const baseDay=dayItem(base), edge=baseDay.periods.find(period=>period.boundary?.kind==='open')
  assert.equal(edge.boundary.missing,null)
  assert.equal(edge.boundary.intervalMs,60000)
  const copy=structuredClone(base)
  dayItem(copy).periods.find(period=>period.boundary?.kind==='open').boundary.intervalMs=59999
  assert.deepEqual(dayItem(copy).boundaries,baseDay.boundaries)
  assert.throws(()=>hkWeekSummary(copy),/证据不一致/)
})
s.test('R1 CLI rejects a contradictory week gap without output',()=>{
  const nowMs=Date.now(), dayText=ms=>new Date(ms+480*minute).toISOString().slice(0,10)
  const weekOf=ms=>dayStart(dayText(ms))-((new Date(dayText(ms)+'T00:00:00Z').getUTCDay()+6)%7)*1440*minute
  let chosen
  for(let i=1;i<=7&&!chosen;i++){
    const ms=nowMs-i*1440*minute, date=dayText(ms), start=dayStart(date), dow=new Date(date+'T00:00:00Z').getUTCDay()
    if(dow===0||dow===6||start+16*60*minute+minute>nowMs) continue
    if(weekOf(start)<weekOf(nowMs)-7*1440*minute) continue
    chosen={date,start}
  }
  assert.ok(chosen,'a completed HK weekday in the retention window is required')
  const sample=join(root,'r1-cli.sqlite'), db=store({file:sample})
  const ticks=['09:30','10:00','14:00'].map(t=>chosen.start+(Number(t.slice(0,2))*60+Number(t.slice(3)))*minute+5000)
  try { for(const at of ticks) tick(db,at) } finally { db.close() }
  const cutoff=`${chosen.date}T16:01+08:00`, args=[paper,sample,cutoff]
  const plain=cli(...args,'--hk-week')
  assert.equal(plain.status,0,plain.stderr)
  const before=readFileSync(sample)
  const fault=`import {registerHooks} from 'node:module';registerHooks({load(url,ctx,next){
    if(!url.endsWith('/lib/watch-history.js')) return next(url,ctx);
    const source='import {paperWatchReceipt as read} from "./watch-history.js?original";'+
      'export function paperWatchReceipt(...args){const r=read(...args);'+
      'const item=r.week.markets.find(entry=>entry.market==="HK"), date=r.day.start;'+
      'item.longestGap={from:new Date(date+"T15:59:00+08:00").toISOString(),'+
      'until:new Date(date+"T16:00:00+08:00").toISOString(),minutes:1};return r}'
    return {format:'module',shortCircuit:true,source}
  }})`
  const preload='data:text/javascript;base64,'+Buffer.from(fault).toString('base64')
  const broken=spawnSync(process.execPath,['--import',preload,script,...args,'--hk-week'],{encoding:'utf8',windowsHide:true})
  assert.equal(broken.status,1)
  assert.equal(broken.stdout,'')
  assert.match(broken.stderr,/港股周复核证据不一致；未核实/)
  assert.doesNotMatch(broken.stderr,/private|lb-watch-read|\.sqlite|\.json|[a-f0-9]{64}/i)
  assert.deepEqual(readFileSync(sample),before)
})
// The shared harness exits immediately on a failed assertion.
process.once('exit',()=>{
  assert.equal(dirname(root),realpathSync(tmpdir()))
  assert.match(basename(root),/^lb-watch-read-[a-zA-Z0-9]{6}$/)
  rmSync(root,{recursive:true,force:true})
})
await s.run()
