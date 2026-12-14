// Repository-only audit. No plugin startup, profile discovery or account API.
import { openSync, closeSync, readSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { paperWatchReceipt } from '../lib/watch-history.js'
import { sessionState } from '../lib/market.js'

function identity(path) {
  const {createdAt,orders} = JSON.parse(readFileSync(path,'utf8'))
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt)) || !Array.isArray(orders)) throw new Error()
  return [path,createdAt]
}

function checkStore(file) {
  // SQLite can create shared-memory files even on a read-only WAL connection.
  // Only accept the supervisor's normal rollback-journal format.
  if (!statSync(file).isFile()) throw new Error()
  const header = Buffer.alloc(20), fd = openSync(file,'r')
  try { readSync(fd,header,0,20,0) } finally { closeSync(fd) }
  if (header.toString('ascii',0,16) !== 'SQLite format 3\0' || header[18] !== 1 || header[19] !== 1) throw new Error()
}

function checkReceipt(args, now) {
  const [paper,file,cutoff,expected] = args
  if (![3,4].includes(args.length) || !isAbsolute(paper) || !isAbsolute(file) ||
      (args.length === 4 && !/^[a-f0-9]{64}$/.test(expected))) {
    throw new Error('用法：node scripts/check-paper-watch.mjs <账本绝对路径> <检查库绝对路径> YYYY-MM-DDTHH:mm+08:00 [sha256] [--hk-close]')
  }
  const until = Date.parse(cutoff)
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d\+08:00$/.test(cutoff) || !Number.isFinite(until) || until > now ||
      new Date(until+8*3600000).toISOString().slice(0,16) !== cutoff.slice(0,16)) throw new Error('截止时间须为已到达的北京时间整分钟')
  let receipt
  try {
    const source = identity(paper)
    checkStore(file)
    const db = new DatabaseSync(file,{readOnly:true})
    try {
      // One ordered SELECT takes the entire snapshot, including its anchor.
      // Do not hold a read lock during calendar projection or hashing.
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='minutes' AND type='table' AND rootpage>0").get()) throw new Error()
      receipt = paperWatchReceipt(db,source,until,now)
    } finally { db.close() }
    if (identity(paper)[1] !== source[1]) throw new Error()
  } catch (err) {
    if (['已超出保留范围','本周无匹配检查记录'].includes(err.message)) throw err
    throw new Error('本地模拟检查记录不可用；未核实')
  }
  if (expected && expected !== receipt.sha256) throw new Error('复验指纹不符；不能沿用原结论')
  return receipt
}

const localTime = iso => new Date(Date.parse(iso)+8*3600000).toISOString().slice(0,16)+'+08:00'
function inconsistent() { throw new Error('港股收盘证据不一致；未核实') }

function closeEvidence(session, periods) {
  const edges = periods.filter(p=>p.boundary?.kind==='close')
  if (session !== 'post') {
    if (edges.length) inconsistent()
    return {status:session==='closed'?'not-scheduled':'pending', missing:null, intervalMs:null,
      delayed:null, failed:null, flagged:null}
  }
  // A missing transition is not a transition with missing samples.
  const period = edges[0]
  if (edges.length!==1 || period.phase!=='post' || period.from!==period.boundary.at) inconsistent()
  const {at,missing,intervalMs,failed,flagged} = period.boundary
  const stamp = Date.parse(at)
  if (sessionState('HK',stamp-1).session!=='open' || sessionState('HK',stamp).session!=='post' ||
      typeof failed!=='boolean' || typeof flagged!=='boolean' ||
      (missing===null ? !Number.isInteger(intervalMs) || intervalMs<=0 || intervalMs>=120000 :
        !['before','after','both'].includes(missing) || intervalMs!==null)) inconsistent()
  return {status:missing?'missing':'paired', missing, intervalMs,
    delayed:missing?null:intervalMs>60000, failed, flagged}
}

function hkPeriods({markets}, date) {
  const items = markets.filter(item=>item.market==='HK')
  if (items.length!==1 || !Array.isArray(items[0].periods)) inconsistent()
  return items[0].periods.filter(period=>period.date===date)
}

function phaseCounts(hk, phase) {
  const counts = {minutes:0,checked:0,missing:0,failed:0,flagged:0}
  for (const p of hk.periods) {
    if (p.phase!==phase) continue
    for (const key of ['minutes','checked','failed','flagged']) counts[key]+=p[key]
    counts.missing+=p.minutes-p.checked
  }
  if (!isDeepStrictEqual(hk.phases[phase],counts.minutes ? counts : undefined)) inconsistent()
  return counts
}

function describeClose({date,cutoff,close,open,post}) {
  const missing = {before:'前一分钟',after:'后一分钟',both:'前后两分钟'}
  const status = {
    'not-scheduled':'默认日历当日无收盘安排', pending:'尚不能判定收盘，首个盘后分钟未结束',
    missing:`收盘${missing[close.missing]}缺少成功检查`,
    paired:`收盘已配对，相隔 ${close.intervalMs} 毫秒，${close.delayed?'延迟（超过 60 秒）':'未延迟'}`,
  }
  const risks = [close.failed && '读取失败',close.flagged && '订单异常'].filter(Boolean)
  const phase = (name,x) => x.minutes ?
    `${name} ${x.checked}/${x.minutes} 分钟，未核实 ${x.missing} 分钟，读取失败 ${x.failed} 分钟，订单异常 ${x.flagged} 分钟。` :
    `${name}暂无已结束的分钟。`
  const gap = open.longestGap
  return `本地模拟 HK 订单检查｜${date}，截至北京时间 ${cutoff.slice(0,16).replace('T',' ')}（不含）。`+
    status[close.status]+(risks.length ? `，收盘相邻分钟出现${risks.join('、')}` : '')+'。'+phase('盘中',open)+
    (gap ? `最长缺口 ${gap.from.slice(11,16)}–${gap.until.slice(11,16)}（不含结束时刻），共 ${gap.minutes} 分钟。` : '')+
    phase('盘后',post)+'有记录不代表持续正常，也不代表已与券商对账。'
}

// Project only the already-verified receipt. Never add fields to its hash input.
export function hkCloseSummary(receipt) {
  const {day,week,mode,sha256} = receipt
  const {date,session} = sessionState('HK',Date.parse(day.until)-1)
  const periods = hkPeriods(day,date)
  const hk = day.markets.find(item=>item.market==='HK')
  if (mode!=='paper' || day.start!==date || day.until!==week.until || !periods.length ||
      periods.length!==hk.periods.length || periods.at(-1).until!==day.until || periods.at(-1).phase!==session ||
      !isDeepStrictEqual(periods,hkPeriods(week,date))) inconsistent()
  const close = closeEvidence(session,periods)
  const open = phaseCounts(hk,'open'), post = phaseCounts(hk,'post'), gap = hk.longestGap
  open.longestGap = gap ? {from:localTime(gap.from),until:localTime(gap.until),minutes:gap.minutes} : null
  const result = {market:'HK',mode,date,cutoff:localTime(day.until),sourceSha256:sha256,close,open,post}
  return {...result,summary:describeClose(result)}
}

export function checkPaperWatch(args, now = Date.now()) {
  if (args.at(-1)!=='--hk-close') return checkReceipt(args,now)
  const receipt = checkReceipt(args.slice(0,-1),now)
  try { return hkCloseSummary(receipt) } catch { inconsistent() }
}

if (import.meta.main === undefined) throw new Error('需要 Node.js 24.2 或更高的 24.x 版本')
if (import.meta.main) {
  try { console.log(JSON.stringify(checkPaperWatch(process.argv.slice(2)),null,2)) }
  catch (err) { console.error(err.message); process.exitCode=1 }
}
