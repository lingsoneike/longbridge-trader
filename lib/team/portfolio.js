// Managed local-paper shared limits, not total broker/account risk.
import { createHash } from 'node:crypto'
const fail=(code,message)=>{throw Object.assign(new Error(`[${code}] ${message}`),{code,definitive:true})}
const fields=(o,keys)=>{if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).some(k=>!keys.includes(k)))fail('TEAM_PORTFOLIO','Invalid portfolio fields')}
const positive=(v,max,integer=true)=>{if(typeof v!=='number'||!Number.isFinite(v)||v<=0||v>max||(integer&&!Number.isSafeInteger(v)))fail('TEAM_PORTFOLIO','Invalid portfolio limit');return v}
export function normalizePortfolioPolicy(raw){
  if(raw==null)return null
  fields(raw,['generation','maxActiveTeams','maxConcurrentCycles','currencies']);fields(raw.currencies,['HKD','USD'])
  const p={generation:positive(raw.generation,Number.MAX_SAFE_INTEGER),maxActiveTeams:positive(raw.maxActiveTeams,10),maxConcurrentCycles:positive(raw.maxConcurrentCycles,10),currencies:{}}
  if(p.maxConcurrentCycles>p.maxActiveTeams)fail('TEAM_PORTFOLIO','Concurrent cycles exceed active teams')
  for(const key of ['HKD','USD'])if(raw.currencies[key]!==undefined){const c=raw.currencies[key];fields(c,['maxConfiguredCapital','maxDailyNotional','maxDailyOrders']);p.currencies[key]={maxConfiguredCapital:positive(c.maxConfiguredCapital,1e10,false),maxDailyNotional:positive(c.maxDailyNotional,1e10,false),maxDailyOrders:positive(c.maxDailyOrders,1000)}}
  if(!Object.keys(p.currencies).length)fail('TEAM_PORTFOLIO','Currency limits required')
  return {...p,digest:createHash('sha256').update(JSON.stringify(p)).digest('hex')}
}
export function validatePortfolioSpecs(policy,specs){
  if(!policy)return
  const sums={};for(const s of specs){const c=policy.currencies[s.currency];if(!c||!s.runtime?.requireCycle)fail('TEAM_PORTFOLIO','Currency policy and cycle protocol required');sums[s.currency]=(sums[s.currency]||0)+s.capital;if(sums[s.currency]>c.maxConfiguredCapital)fail('TEAM_PORTFOLIO_CAPITAL','Configured team capital exceeds managed currency cap')}
}
export function installPortfolio(db,{tx,event,invalidate}){
  const get=()=>db.prepare('SELECT * FROM team_portfolio WHERE id=1').get()
  const active=()=>db.prepare("SELECT COUNT(*) n FROM team_config WHERE status='active'").get().n
  const running=()=>db.prepare("SELECT COUNT(*) n FROM team_cycles WHERE state='running'").get().n
  const pauseAll=(now,reason)=>{for(const row of db.prepare("SELECT pipeline FROM team_config WHERE status='active'").all()){invalidate(row.pipeline,now,reason);db.prepare("UPDATE team_config SET status='paused',updatedAt=? WHERE pipeline=?").run(now,row.pipeline);event(row.pipeline,'team.paused',now,{reason})}}
  function assertReady(){const r=get();if(r&&r.status!=='approved')fail('TEAM_PORTFOLIO_PENDING','Portfolio policy requires explicit approval');const p=r?JSON.parse(r.policy):null;if(active()>(p?.maxActiveTeams??1))fail('TEAM_PORTFOLIO_ACTIVE','Active team limit exceeded');return p}
  return {
    status(){const r=get();return {status:r?.status??'single-team-default',policy:r?JSON.parse(r.policy):null,active:active(),running:running(),scope:'managed-local-paper-only'}},
    initialize(policy,now){return tx(()=>{const previous=get();if(!policy){if(previous&&previous.status!=='removed'){db.prepare("UPDATE team_portfolio SET status='removed' WHERE id=1").run();pauseAll(now,'portfolio-removed')}else if(!previous&&active()>1)pauseAll(now,'single-team-default');return}
      if(previous?.digest===policy.digest){if(previous.status==='removed')db.prepare("UPDATE team_portfolio SET status='pending' WHERE id=1").run();return}
      if(previous&&policy.generation<=previous.generation)fail('TEAM_PORTFOLIO_GENERATION','Increase portfolio generation')
      db.prepare("INSERT INTO team_portfolio VALUES(1,?,?,?,'pending') ON CONFLICT(id) DO UPDATE SET generation=excluded.generation,digest=excluded.digest,policy=excluded.policy,status='pending'").run(policy.generation,policy.digest,JSON.stringify(policy));pauseAll(now,'portfolio-changed');event('portfolio','policy.registered',now,{digest:policy.digest,generation:policy.generation})})},
    approve(policy,digest,now){return tx(()=>{const r=get();if(!policy||!r||r.status!=='pending'||r.digest!==digest||policy.digest!==digest)fail('TEAM_PORTFOLIO_PENDING','Configured policy digest must match');db.prepare("UPDATE team_portfolio SET status='approved' WHERE id=1").run();event('portfolio','policy.approved',now,{digest});return this.status()})},
    assertReady,
    assertActivate(spec){const p=assertReady();if(p&&(!p.currencies[spec.currency]||!spec.runtime?.requireCycle))fail('TEAM_PORTFOLIO','Currency or cycle policy missing');const already=db.prepare("SELECT 1 FROM team_config WHERE pipeline=? AND status='active'").get(spec.pipeline);if(!already&&active()>=(p?.maxActiveTeams??1))fail('TEAM_PORTFOLIO_ACTIVE','Active team limit reached')},
    assertStart(){const p=assertReady();if(running()>=(p?.maxConcurrentCycles??1))fail('TEAM_PORTFOLIO_CONCURRENT','Concurrent cycle limit reached')},
    assertReserve(spec,day,cents){const p=assertReady();if(!p)return;const c=p.currencies[spec.currency];if(!c||!spec.runtime?.requireCycle)fail('TEAM_PORTFOLIO','Currency or cycle policy missing');const total=db.prepare('SELECT COUNT(*) n,COALESCE(SUM(cents),0) total FROM execution_intents WHERE currency=? AND day=?').get(spec.currency,day);if(total.n>=c.maxDailyOrders||total.total+cents>Math.floor(c.maxDailyNotional*100))fail('TEAM_PORTFOLIO_QUOTA','Shared managed daily limit reached')}
  }
}
