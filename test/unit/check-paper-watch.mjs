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
import { checkPaperWatch, hkCloseSummary } from '../../scripts/check-paper-watch.mjs'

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
// The shared harness exits immediately on a failed assertion.
process.once('exit',()=>{
  assert.equal(dirname(root),realpathSync(tmpdir()))
  assert.match(basename(root),/^lb-watch-read-[a-zA-Z0-9]{6}$/)
  rmSync(root,{recursive:true,force:true})
})
await s.run()
