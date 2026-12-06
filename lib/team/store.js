// Opt-in Node 22+ SQLite. No implicit JSON fallback, no network in a transaction.
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { installCycles } from './cycles.js'
import { installPortfolio } from './portfolio.js'
import { installExperiments } from './experiments.js'
const require = createRequire(import.meta.url)
const err = (code, message) => Object.assign(new Error(`[${code}] ${message}`), { code, definitive: true })
const cycleColumns = `fence INTEGER PRIMARY KEY AUTOINCREMENT,pipeline TEXT NOT NULL,slot TEXT NOT NULL,digest TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('running','done','failed')),startedAt INTEGER NOT NULL,leaseUntil INTEGER NOT NULL,endAt INTEGER NOT NULL,finishedAt INTEGER,reason TEXT`

// Keep historical attempts and all ticket bindings. Only the normal-start check
// (inside BEGIN IMMEDIATE) enforces a one-shot slot; explicit recovery may append.
function migrateCycleAttempts(db, tx) {
  const legacy = () => db.prepare("PRAGMA index_list('team_cycles')").all().some(index => index.origin === 'u')
  if (!legacy()) return
  tx(() => {
    if (!legacy()) return
    const last = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='team_cycles'").get()?.seq ?? 0
    db.exec(`CREATE TABLE team_cycles_recovery_migration(${cycleColumns});
      INSERT INTO team_cycles_recovery_migration SELECT fence,pipeline,slot,digest,state,startedAt,leaseUntil,endAt,finishedAt,reason FROM team_cycles;
      DROP TABLE team_cycles;
      ALTER TABLE team_cycles_recovery_migration RENAME TO team_cycles;
      CREATE UNIQUE INDEX one_running_cycle ON team_cycles(pipeline) WHERE state='running';
      CREATE INDEX team_cycles_slot ON team_cycles(pipeline,slot,fence);`)
    db.prepare("DELETE FROM sqlite_sequence WHERE name='team_cycles'").run()
    db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('team_cycles',?)").run(last)
  })
}

export function openTeamStore(file, { readOnly = false } = {}) {
  let DatabaseSync
  try { ({ DatabaseSync } = require('node:sqlite')) } catch { throw err('TEAM_STORAGE', '当前 Node 不支持 node:sqlite；试点保持关闭。') }
  if (!readOnly) mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file, { readOnly })
  db.exec('PRAGMA busy_timeout=5000;')
  if (!readOnly) db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS team_config(pipeline TEXT PRIMARY KEY, digest TEXT NOT NULL, generation INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('paused','active')), updatedAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS workspace_team_specs(pipeline TEXT PRIMARY KEY REFERENCES team_config(pipeline), raw TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS execution_intents(ticketKey TEXT PRIMARY KEY, pipeline TEXT NOT NULL, digest TEXT NOT NULL, slot TEXT NOT NULL, day TEXT NOT NULL, currency TEXT NOT NULL, cents INTEGER NOT NULL CHECK(cents>0), state TEXT NOT NULL CHECK(state IN ('reserved','completed','rejected','unknown')), createdAt INTEGER NOT NULL, orderId TEXT);
    CREATE INDEX IF NOT EXISTS intent_day ON execution_intents(pipeline,day);
    CREATE TABLE IF NOT EXISTS team_events(id INTEGER PRIMARY KEY AUTOINCREMENT, pipeline TEXT NOT NULL, type TEXT NOT NULL, at INTEGER NOT NULL, detail TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS team_cycles(${cycleColumns});
    CREATE INDEX IF NOT EXISTS team_cycles_slot ON team_cycles(pipeline,slot,fence);
    CREATE UNIQUE INDEX IF NOT EXISTS one_running_cycle ON team_cycles(pipeline) WHERE state='running';
    CREATE TABLE IF NOT EXISTS cycle_tickets(ticketKey TEXT PRIMARY KEY,fence INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS team_portfolio(id INTEGER PRIMARY KEY CHECK(id=1),generation INTEGER NOT NULL,digest TEXT NOT NULL,policy TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('pending','approved','removed')));
    CREATE TABLE IF NOT EXISTS team_experiments(id TEXT PRIMARY KEY,pipeline TEXT NOT NULL,digest TEXT NOT NULL,label TEXT NOT NULL,registeredAt INTEGER NOT NULL,cutoff INTEGER NOT NULL,endAt INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS team_intent_details(ticketKey TEXT PRIMARY KEY,symbol TEXT NOT NULL,side TEXT NOT NULL,quantity INTEGER NOT NULL,strategyVersion TEXT,strategyDigest TEXT);
    CREATE TABLE IF NOT EXISTS team_recovery_runs(pipeline TEXT NOT NULL,digest TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(pipeline,digest));
    CREATE TABLE IF NOT EXISTS team_experiment_results(id TEXT PRIMARY KEY,result TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS team_experiment_strategies(id TEXT PRIMARY KEY,version TEXT NOT NULL,digest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS team_experiment_jobs(id TEXT PRIMARY KEY,nextAt INTEGER NOT NULL,lastReason TEXT);
    CREATE INDEX IF NOT EXISTS experiment_jobs_due ON team_experiment_jobs(nextAt);`)
  const tx = fn => { db.exec('BEGIN IMMEDIATE'); try { const result = fn(); db.exec('COMMIT'); return result } catch (e) { db.exec('ROLLBACK'); throw e } }
  if (!readOnly) {
    try { migrateCycleAttempts(db, tx) } catch (error) { db.close(); throw error }
  }
  const get = pipeline => db.prepare('SELECT * FROM team_config WHERE pipeline=?').get(pipeline)
  const unresolved = pipeline => db.prepare("SELECT COUNT(*) n FROM execution_intents WHERE pipeline=? AND state IN ('reserved','unknown')").get(pipeline).n
  const event = (pipeline, type, at, detail) => db.prepare('INSERT INTO team_events(pipeline,type,at,detail) VALUES(?,?,?,?)').run(pipeline,type,at,JSON.stringify(detail))
  // Read-only clients may inspect a pre-migration Pilot DB.
  const hasTable = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  const hasCycles = hasTable('team_cycles')
  const hasPortfolio = hasTable('team_portfolio')
  const hasIntentDetails = hasTable('team_intent_details')
  const intentDetails = hasIntentDetails ? 'LEFT JOIN team_intent_details d USING(ticketKey)' : ''
  const intentDetailFields = hasIntentDetails ? ',d.symbol,d.side,d.quantity,d.strategyVersion,d.strategyDigest' : ''
  const cycleJoin = hasCycles ? 'LEFT JOIN cycle_tickets b USING(ticketKey) LEFT JOIN team_cycles c ON c.fence=b.fence' : ''
  const cycleFields = hasCycles ? ',c.endAt,c.leaseUntil,c.finishedAt' : ''
  const executionFacts = pipeline => db.prepare(
    `SELECT i.*${intentDetailFields}${cycleFields} FROM execution_intents i ${intentDetails} ${cycleJoin}
     WHERE i.pipeline=? ORDER BY i.createdAt,i.ticketKey`
  ).all(pipeline)
  const portfolio=hasPortfolio?installPortfolio(db,{tx,event,invalidate:(...args)=>cycles.invalidate(...args)}):null
  const cycles = hasCycles ? installCycles(db,{tx,get,unresolved,event,
    assertStart:()=>portfolio?.assertStart(),assertActivate:spec=>portfolio?.assertActivate(spec)}) : null
  const experiments = hasTable('team_experiments')
    ? installExperiments(db, {
      tx, get, event, hasResults: hasTable('team_experiment_results'),
      hasStrategies: hasTable('team_experiment_strategies'), hasJobs: hasTable('team_experiment_jobs'),
    })
    : null
  return {
    get, unresolved, cycles, portfolio, experiments, executionFacts,
    expectsPaper: () => !!db.prepare("SELECT 1 FROM execution_intents WHERE state<>'rejected' LIMIT 1").get() ||
      (hasTable('workspace_team_specs') && !!db.prepare('SELECT 1 FROM workspace_team_specs LIMIT 1').get()),
    usage(pipeline,day,slot) {
      const daily=db.prepare('SELECT COUNT(*) n,COALESCE(SUM(cents),0) cents FROM execution_intents WHERE pipeline=? AND day=?').get(pipeline,day)
      const cycle=db.prepare('SELECT COUNT(*) n FROM execution_intents WHERE pipeline=? AND slot=?').get(pipeline,slot)
      return {dailyOrders:daily.n,dailyNotional:daily.cents/100,cycleOrders:cycle.n}
    },
    cycleReport(pipeline,limit=50) {
      if(!Number.isSafeInteger(limit)||limit<1||limit>500) throw err('TEAM_LIMIT','limit must be 1..500')
      if(!hasCycles) return []
      return db.prepare('SELECT * FROM team_cycles WHERE pipeline=? ORDER BY fence DESC LIMIT ?').all(pipeline,limit).map(c=>({...c,
        tickets:db.prepare('SELECT t.ticketKey,i.state AS intentState,i.cents,i.currency,i.orderId FROM cycle_tickets t LEFT JOIN execution_intents i ON t.ticketKey=i.ticketKey WHERE t.fence=? ORDER BY t.ticketKey').all(c.fence)
      }))
    },
    learningFacts() {
      // A consistent SQLite read snapshot; caller must use the matching paper ledger.
      db.exec('BEGIN'); try {
        const facts = {intents:db.prepare(`SELECT i.*${intentDetailFields} FROM execution_intents i ${intentDetails} ORDER BY i.createdAt,i.ticketKey`).all(),
          cycles:hasCycles?db.prepare('SELECT * FROM team_cycles ORDER BY fence').all():[],
          bindings:hasCycles?db.prepare('SELECT * FROM cycle_tickets ORDER BY ticketKey').all():[]}
        db.exec('COMMIT'); return facts
      } catch(error) {db.exec('ROLLBACK');throw error}
    },
    list: () => db.prepare('SELECT * FROM team_config ORDER BY pipeline').all(),
    workspaceSpecs() {
      if (!hasTable('workspace_team_specs')) return []
      return db.prepare('SELECT pipeline,raw FROM workspace_team_specs ORDER BY pipeline').all()
    },
    registerWorkspace(spec, raw, now) { return tx(() => {
      if (get(spec.pipeline)) throw err('TEAM_ALREADY_CONFIGURED', '管线已有试点，不能用草稿覆盖。')
      db.prepare("INSERT INTO team_config VALUES(?,?,?,'paused',?)").run(spec.pipeline,spec.digest,spec.generation,now)
      db.prepare('INSERT INTO workspace_team_specs (pipeline,raw) VALUES(?,?)').run(spec.pipeline,JSON.stringify(raw))
      event(spec.pipeline,'config.registered',now,{digest:spec.digest,generation:spec.generation,source:'workspace'})
      return get(spec.pipeline)
    }) },
    status: pipeline => ({ config: get(pipeline) || null, cycle: cycles?.latest(pipeline) || null, unresolved: unresolved(pipeline), recent: db.prepare('SELECT ticketKey,slot,day,state,cents,orderId FROM execution_intents WHERE pipeline=? ORDER BY createdAt DESC LIMIT 20').all(pipeline) }),
    register(spec, now = Date.now()) { return tx(() => {
      const previous = get(spec.pipeline)
      if (previous?.digest === spec.digest) return previous
      if (previous && spec.generation <= previous.generation) throw err('TEAM_GENERATION', '修改配置必须增加 generation。')
      cycles.invalidate(spec.pipeline,now,'config-changed')
      db.prepare("INSERT INTO team_config VALUES(?,?,?,'paused',?) ON CONFLICT(pipeline) DO UPDATE SET digest=excluded.digest,generation=excluded.generation,status='paused',updatedAt=excluded.updatedAt").run(spec.pipeline,spec.digest,spec.generation,now)
      event(spec.pipeline,'config.registered',now,{ digest: spec.digest, generation: spec.generation }); return get(spec.pipeline)
    }) },
    activate(spec, digest, now = Date.now()) { return tx(() => {
      const row = get(spec.pipeline)
      if (!row || row.digest !== digest || digest !== spec.digest || now >= Date.parse(spec.pilotUntil) || unresolved(spec.pipeline)) throw err('TEAM_NOT_READY','配置未确认、试点到期或存在未决执行意图。')
      portfolio?.assertActivate(spec)
      db.prepare("UPDATE team_config SET status='active',updatedAt=? WHERE pipeline=?").run(now,spec.pipeline)
      event(spec.pipeline,'team.activated',now,{digest}); return get(spec.pipeline)
    }) },
    pause(pipeline, now = Date.now(), reason = 'operator') { return tx(() => {
      if (!get(pipeline)) throw err('TEAM_UNKNOWN','未登记试点。')
      cycles.invalidate(pipeline,now,reason)
      db.prepare("UPDATE team_config SET status='paused',updatedAt=? WHERE pipeline=?").run(now,pipeline)
      event(pipeline,'team.paused',now,{reason}); return get(pipeline)
    }) },
    reserve(spec, { ticketKey, day, slot, cents, order, now = Date.now() }) { return tx(() => {
      const row = get(spec.pipeline)
      if (!row || row.status !== 'active' || row.digest !== spec.digest || now >= Date.parse(spec.pilotUntil)) throw err('TEAM_PAUSED','团队未激活、配置变化或试点到期。')
      if (spec.runtime?.requireCycle) cycles.assertTicket(spec,slot,now,ticketKey)
      if (!Number.isSafeInteger(cents) || cents <= 0 || cents > Math.floor(spec.maxOrderNotional * 100)) throw err('TEAM_ORDER_LIMIT','单笔额度超限。')
      if (db.prepare('SELECT 1 FROM execution_intents WHERE ticketKey=?').get(ticketKey)) throw err('TEAM_DUPLICATE','票据已经登记执行意图，不重复提交。')
      if (unresolved(spec.pipeline)) throw err('TEAM_UNKNOWN_ORDER','有未决执行意图，拒绝新订单。')
      const totals = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(cents),0) total FROM execution_intents WHERE pipeline=? AND day=?').get(spec.pipeline,day)
      const cycle = db.prepare('SELECT COUNT(*) n FROM execution_intents WHERE pipeline=? AND slot=?').get(spec.pipeline,slot)
      if (totals.n >= spec.maxOrdersPerDay || totals.total+cents > Math.floor(spec.maxDailyNotional*100) || cycle.n >= spec.maxOrdersPerCycle) throw err('TEAM_QUOTA','日额度或本轮次数已用完。')
      portfolio?.assertReserve(spec,day,cents)
      db.prepare("INSERT INTO execution_intents VALUES(?,?,?,?,?,?,?,'reserved',?,NULL)").run(ticketKey,spec.pipeline,spec.digest,slot,day,spec.currency,cents,now)
      if (order) {
        db.prepare('INSERT INTO team_intent_details VALUES(?,?,?,?,?,?)')
          .run(ticketKey, order.symbol, order.side, order.quantity, spec.strategy?.version ?? null, spec.strategy?.digest ?? null)
      }
      event(spec.pipeline,'intent.reserved',now,{ticketKey,slot,cents}); return ticketKey
    }) },
    recoverIntents(pipeline, digest, readPlan, now = Date.now()) { return tx(() => {
      const previous = db.prepare('SELECT result FROM team_recovery_runs WHERE pipeline=? AND digest=?').get(pipeline, digest)
      if (previous) return JSON.parse(previous.result)
      if (get(pipeline)?.status !== 'paused') throw err('TEAM_RECOVERY_PAUSE_REQUIRED', '请先暂停团队。')
      const plan = readPlan(executionFacts(pipeline))
      if (plan.digest !== digest || !plan.candidates.length) throw err('TEAM_RECOVERY_CHANGED', '核对证据已变化或无可恢复意图，请重新预览。')
      const update = db.prepare('UPDATE execution_intents SET state=?,orderId=? WHERE ticketKey=? AND pipeline=? AND state=?')
      for (const row of plan.candidates) {
        const result = update.run(row.state, row.orderId, row.ticketKey, pipeline, row.previousState)
        if (result.changes !== 1) throw err('TEAM_RECOVERY_CHANGED', '意图状态已变化，请重新预览。')
        event(pipeline, 'intent.reconciled', now, { ...row, planDigest: digest })
      }
      const result = { pipeline, digest, reconciled: plan.candidates, remaining: unresolved(pipeline), at: now }
      db.prepare('INSERT INTO team_recovery_runs VALUES(?,?,?)').run(pipeline, digest, JSON.stringify(result))
      return result
    }) },
    finish(ticketKey, state, orderId = null, now = Date.now()) { return tx(() => {
      if (!['completed','rejected','unknown'].includes(state)) throw err('TEAM_STATE','状态无效。')
      const row = db.prepare("SELECT * FROM execution_intents WHERE ticketKey=? AND state='reserved'").get(ticketKey)
      if (!row) throw err('TEAM_STATE','意图不存在或已处理。')
      db.prepare('UPDATE execution_intents SET state=?,orderId=? WHERE ticketKey=?').run(state,orderId,ticketKey)
      event(row.pipeline,`intent.${state}`,now,{ticketKey,orderId}); return true
    }) },
    close: () => db.close(),
  }
}
