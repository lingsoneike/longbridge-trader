// C03. Synthetic in-memory events only; no account, home directory, or market provider.
import assert from 'node:assert/strict'
import { forecastReview } from '../longbridge-trader/lib/forecast-review.js'
const now=Date.parse('2026-12-14T23:00:00+08:00'), day=86400000, cutoff=now-7*day
const roles=['short','long','allocator']
// Expectations use integer prices and tabulated boundary cases, not the plugin's settlement code.
const prices=[949,950,951,998,999,1000,1001,1002,1049,1050,1051]
const scenarios=[
  ['up',null,'LLLLFFFWWWW'],
  ['down',null,'WWWWFFFLLLL'],
  ['sideways',null,'LWWWWWWWWWL'],
  ['up',1050,'LLLLLLLLLWW'],
  ['down',950,'WWLLLLLLLLL'],
]
const pairs=[[5000,5000],[7999,6500],[8000,7999],[8000,8000],[9100,8000],[10000,10000]]
let seq=0, runs=0, total=0, n=0, hits=0
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-12,`${a} != ${b}`)
function score(result,p,wins,count) {
  const high=p>=8000?count:0
  assert.deepEqual([result.high,result.misses],[high,high?count-wins:0])
  if (!count) return assert.deepEqual([result.mean,result.brier],[null,null])
  near(result.mean,p/10000)
  near(result.brier,(wins*(10000-p)**2+(count-wins)*p**2)/(count*1e8))
}
for(const [at,window] of [[cutoff-1,'prior'],[cutoff,'in'],[now,'in'],[now+1,'future']])
for(const [delay,classification] of [[-1,'early'],[0,'in'],[day,'in'],[day+1,'late']])
for(const source of ['长桥 CLI','长桥 OpenAPI','公开行情','调用方提供'])
for(let seed=0;seed<pairs.length;seed++) {
  const items=[],expected=[]
  let invalid=0,prior=0
  for(const [idx,role] of roles.entries()) {
    const [p,q]=pairs[(seed+idx)%pairs.length]
    const exp={role,n:0,hits:0,flat:0,weak:0,late:0,open:0,overdue:0,p,q}
    expected.push(exp)
    // Mix role populations: short = directional, long = target, allocator = range.
    const choices=[scenarios.slice(0,2),scenarios.slice(3),[scenarios[2]]][idx]
    for(const [direction,targetPrice,labels] of choices) {
      assert.equal(labels.length,prices.length)
      for(const [i,actualPrice] of prices.entries()) {
        const outcome={W:'win',F:'flat',L:'loss'}[labels[i]],dueAt=at-delay,createdAt=dueAt-day
        items.push(Object.freeze({id:'F'+String(++seq).padStart(6,'0'),symbol:`SYN${seq}.HK`,role,direction,targetPrice,
          actualPrice,basePrice:1000,returnPct:(actualPrice-1000)/1000,createdAt,basisAt:createdAt,dueAt,settledAt:at,
          horizonDays:1,confidence:p/10000,effectiveConfidence:q/10000,outcome,baseSource:'market',priceSource:source}))
        if(window==='prior') prior++
        else if(window==='future'||classification==='early') invalid++
        else if(classification==='late') exp.late++
        else if(source==='调用方提供') exp.weak++
        else if(outcome==='flat') exp.flat++
        else {exp.n++;if(outcome==='win') exp.hits++}
      }
    }
  }
  const test=data=>forecastReview(Object.freeze({items:Object.freeze(data)}),{now,days:7})
  const result=test(items)
  assert.deepEqual([result.invalid,result.prior,result.roles.length],[invalid,prior,3])
  for(const [idx,row] of result.roles.entries()) {
    const {p,q,...fields}=expected[idx]
    for(const key in fields) assert.equal(row[key],fields[key],`${key} role=${row.role} at=${at} delay=${delay} source=${source}`)
    if(fields.n) near(row.hitRate,fields.hits/fields.n); else assert.equal(row.hitRate,null)
    score(row.claimed,p,fields.hits,fields.n);score(row.effective,q,fields.hits,fields.n)
    n+=row.n;hits+=row.hits
  }
  assert.equal(result.roles.reduce((t,r)=>t+r.n+r.open+r.flat+r.late+r.weak,invalid+prior),items.length)
  assert.deepEqual(test([...items].reverse()),result)
  runs++;total+=items.length
}
assert.deepEqual([runs,total,n,hits],[384,21120,3528,1512])
console.log(process.version,{runs,total,n,hits,reversed:runs})
