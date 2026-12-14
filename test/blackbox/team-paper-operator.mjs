// Real plugin HTTP routes through a fake host and fake quote/broker provider.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { suite } from '../unit/_harness.mjs'
import { boot, home, cleanup, gate } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { normalizeTeamSpec } from '../../lib/team/spec.js'

const realNow = Date.now
let time = Date.parse('2026-11-30T10:00:00+08:00')
Date.now = () => time
const fake = installFakeBroker({ now: () => time })
const credentialsFile = join(home(), 'fixture-quote-credentials.json')
const auditFile = join(home(), 'fixture-operator.audit.jsonl')
const paperFile = join(home(), 'fixture-operator-paper.json')
writeFileSync(credentialsFile, JSON.stringify({ appKey: 'key', appSecret: 'secret', accessToken: fakeToken() }))
const raw = { apiVersion: 'team/v2', kind: 'TradingTeam', metadata: { pipeline: 'PL000001', generation: 1 }, spec: {
  mode: 'paper', pool: 'short', currency: 'HKD', capital: 60000, symbols: ['9988.HK'],
  schedule: { timezone: 'Asia/Hong_Kong', everyMinutes: 30, pilotUntil: '2026-12-02T16:00:00+08:00' },
  runtime: { requireCycle: true, leaseSeconds: 300 },
  risk: { maxOrderNotional: 10000, maxDailyNotional: 20000, maxOrdersPerDay: 2, maxOrdersPerCycle: 1, maxMarketDataAgeMs: 60000, minThesisChars: 40, minEvidence: 1 },
} }
const spec = normalizeTeamSpec(raw)
// The ledger must predate the fixture clock, independently of the host date.
writeFileSync(paperFile, JSON.stringify({version:3, createdAt:new Date(time-1000).toISOString(), seq:0,
  cash:{HKD:1000000,USD:100000,CNH:500000}, positions:{},shorts:{},orders:[],adjustments:[], realized:{short:0,long:0,unassigned:0}}))
const app = await boot({ mode: 'paper', paperOnly: true, toolExposure: 'custom', toolsets: { intel: true, market: true },
  credentialsFile, auditFile, paperFile, stateFile: join(home(), 'fixture-operator.json'), teamPilotSpecs: [raw],
  useCli: false, publicQuotes: false, verifyEvidence: false, watchdogEnabled: false,
})
const call = (body, headers) => app.call('/api/longbridge-trader/action', { method: 'POST', body, headers })
const desktopHeaders = { origin: undefined, 'sec-fetch-site': undefined, 'x-longbridge-operator': '1' }
async function action(body, headers) {
  const res = await call(body, headers)
  assert.equal(res.status, 200, res.text)
  return res.json.data
}
async function refusal(body, code, headers) {
  const res = await call(body, headers)
  assert.notEqual(res.status, 200, res.text)
  assert.equal(res.json.error.code, code, res.text)
}
async function snapshot() {
  const res = await app.call('/api/longbridge-trader/snapshot')
  assert.equal(res.status, 200, res.text)
  return res.json.data
}
const pipeline = spec.pipeline
const evaluation = async () => JSON.parse(await app.tools.get('lb_observe').execute({view:'evaluation',format:'json'},{})).data
const propose = (cycle, side, key) => ({ action: 'team-paper-propose', confirm: 'PROPOSE_LOCAL_PAPER', pipeline,
  digest: spec.digest, fence: cycle.fence, clientRequestId: key, symbol: '9988.HK', side, quantity: 100, confidence: 0.75,
  thesis: '这是本地模拟盘自动化回归使用的虚构证据与固定行情，只用于验证受信操作员提案审核执行和风险边界，不构成投资判断。', evidenceIds: ['E000001'],
})
const ticketAction = (cycle, phase, ticketId) => ({ action: `team-paper-${phase}`, pipeline,
  digest: spec.digest, fence: cycle.fence, ticketId, confirm: `${phase.toUpperCase()}_LOCAL_PAPER`,
})
const start = () => action({ action: 'team-cycle-start', pipeline, digest: spec.digest })
const finish = cycle => action({ action: 'team-cycle-finish', pipeline, fence: cycle.fence })
const s = suite('blackbox-team-paper-operator')
let cycle, crew, buy
s.test('credentials stay server-side; operator actions are not model tools', async () => {
  for (const name of ['lb_propose', 'lb_review', 'lb_execute_ticket', 'lb_crew']) assert.ok(!app.tools.has(name))
  await action({ action: 'pipeline-create', pipeline: { name: 'pilot', theme: 'pilot', pool: 'short', capital: 60000, currency: 'HKD', symbols: ['9988.HK'], markets: ['HK'] } })
  const opened = await action({ action: 'crew-open', pipeline })
  crew = opened.brief.match(/crew="([A-F0-9]+)"/)?.[1]
  assert.ok(crew)
  // Evidence registration does not need the crew credential.
  await app.tools.get('lb_evidence').execute({ action: 'add', symbol: '9988.HK', pipeline,
    url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000001.pdf', title: '测试用公司公告',
    summary: '测试资料', direction: 'neutral', publishedAt: new Date(time).toISOString(),
  }, {})
  await action({ action: 'team-pilot-activate', pipeline, confirm: 'ACTIVATE_PAPER', digest: spec.digest })
  const teams=async()=>JSON.parse(await app.tools.get('lb_observe').execute({view:'teams',format:'json'},{})).data
  assert.equal((await teams()).rows[0].pilot,'registered')
  cycle = (await start()).cycle
  const view=await snapshot()
  assert.equal(view.pipelines.find(p=>p.id===pipeline).enabled,true)
  assert.deepEqual(view.teamActivity,await teams())
  assert.equal(view.teamActivity.rows[0].pilot,'running')
  assert.equal(view.teamActivity.rows[0].schedule.state,'absent')
  const body = propose(cycle, 'buy', 'fixture-buy')
  gate.admitted = false
  try { await refusal(body, 'AUTH_UNAVAILABLE', desktopHeaders) } finally { gate.admitted = true }
  gate.browser = false
  try {
    await refusal(body, 'BROWSER_OPERATOR_REQUIRED')
    await refusal(body, 'BROWSER_OPERATOR_REQUIRED', desktopHeaders)
  } finally { gate.browser = true }
  await refusal(body, 'BROWSER_OPERATOR_REQUIRED', { origin: undefined })
  await refusal(body, 'BROWSER_OPERATOR_REQUIRED', { ...desktopHeaders, origin: '' })
  await refusal(body, 'BROWSER_OPERATOR_REQUIRED', { ...desktopHeaders, 'sec-fetch-site': 'cross-site' })
  await refusal(body, 'CROSS_ORIGIN', { ...desktopHeaders, origin: 'null' })
  await refusal(body, 'CROSS_ORIGIN', { ...desktopHeaders, origin: 'https://elsewhere.example' })
  const preflight = await app.call('/api/longbridge-trader/action', { method: 'OPTIONS', headers: {
    origin: 'https://elsewhere.example', 'access-control-request-method': 'POST',
    'access-control-request-headers': 'x-longbridge-operator,content-type',
  } })
  assert.equal(preflight.status, 405)
  assert.equal(preflight.headers.get('access-control-allow-origin'), null)
  await refusal({ ...body, confirm: false }, 'CONFIRM_REQUIRED')
  await refusal({ ...body, digest: '0'.repeat(64) }, 'TEAM_GENERATION')
  await refusal({ ...body, fence: cycle.fence + 1 }, 'TEAM_STALE_CYCLE')
  await refusal({ ...body, symbol: '700.HK' }, 'TEAM_PAPER_INPUT')
  assert.deepEqual((await snapshot()).teamPilots[0].operatorTickets, [])
  assert.equal(fake.state.submitted.length, 0)
})
s.test('operator independently proposes, reviews and executes one ticket; repeated execute is refused', async () => {
  const body = propose(cycle, 'buy', 'fixture-buy')
  buy = await action(body, desktopHeaders)
  assert.match(buy.ticketId, /^T\d{6,}$/)
  assert.equal(buy.status, 'proposed')
  assert.deepEqual(await action(body), buy)
  await refusal(ticketAction(cycle, 'review', 'T900000'), 'TEAM_TICKET_SCOPE')
  assert.equal((await action(ticketAction(cycle, 'review', buy.ticketId), desktopHeaders)).status, 'approved')
  const current = await snapshot()
  assert.equal(current.teamPilots[0].operatorTickets[0].status, 'approved')
  assert.ok(!JSON.stringify(current).includes(crew))
  // Revoke the browser peer after the request is admitted, while execution
  // waits for its fresh quote. The final check must precede any durable intent.
  const originalQuote = fake.contexts.quote.quote
  let reachedQuote
  let releaseQuote
  const reached = new Promise(resolve => { reachedQuote = resolve })
  const release = new Promise(resolve => { releaseQuote = resolve })
  fake.contexts.quote.quote = async function (...args) {
    reachedQuote()
    await release
    return originalQuote.apply(this, args)
  }
  const pending = call(ticketAction(cycle, 'execute', buy.ticketId), desktopHeaders)
  try {
    assert.equal(await Promise.race([reached.then(() => 'quote'), pending.then(res => res.text)]), 'quote')
    gate.browser = false
    releaseQuote()
    const rejected = await pending
    assert.equal(rejected.status, 403, rejected.text)
    assert.equal(rejected.json.error.code, 'BROWSER_OPERATOR_REQUIRED', rejected.text)
  } finally {
    gate.browser = true
    releaseQuote()
    fake.contexts.quote.quote = originalQuote
  }
  const unfilled = await snapshot()
  assert.equal(unfilled.teamPilots[0].operatorTickets[0].status, 'approved')
  assert.equal(unfilled.teamPilots[0].unresolved, 0)
  assert.deepEqual(unfilled.account.positions, [])
  assert.equal(fake.state.submitted.length, 0)
  assert.equal((await action(ticketAction(cycle, 'execute', buy.ticketId), desktopHeaders)).status, 'used')
  await refusal(ticketAction(cycle, 'execute', buy.ticketId), 'ALREADY_USED')
  assert.equal((await snapshot()).account.positions[0].quantity, 100)
  assert.equal((await finish(cycle)).cycle.reason, 'intents-recorded')
  const open = await evaluation()
  assert.equal(open.pilots.rows[0].code,'NO_CLOSED_EPISODES')
  assert.equal(open.pilots.rows[0].review,undefined)
  assert.equal(open.byCurrency[0].review.netPnl,null)
  assert.ok(open.byCurrency[0].unfinishedCycleFees>0)
})
s.test('next cycle cannot reuse old tickets and closes one learning episode with no broker submissions', async () => {
  time = Date.parse('2026-11-30T10:30:00+08:00')
  const next = (await start()).cycle
  await refusal(ticketAction(next, 'execute', buy.ticketId), 'TEAM_STALE_TICKET')
  const sell = await action(propose(next, 'sell', 'fixture-sell'))
  await action(ticketAction(next, 'review', sell.ticketId))
  const result = await action(ticketAction(next, 'execute', sell.ticketId))
  assert.equal(result.status, 'used')
  await finish(next)
  const report = await action({ action: 'team-learn-report', pipeline })
  assert.equal(report.episodes.length, 1)
  assert.equal(report.episodes[0].cycleIds.length, 2)
  const before = readFileSync(paperFile,'utf8')
  const resultView = await evaluation()
  const [row] = resultView.pilots.rows
  assert.equal(row.pipeline,pipeline)
  assert.equal(row.code,'VERIFIED')
  assert.equal(row.closed,1)
  assert.equal(row.netPnl,report.episodes[0].netPnl)
  assert.equal(row.fees,report.episodes[0].fees)
  assert.equal(row.sameDay,1)
  assert.equal(row.review.weeksWithCloses,1)
  const week = row.review.weeks.at(-1)
  assert.equal(week.monday,'2026-11-30')
  assert.equal(week.netPnl,row.netPnl)
  assert.equal(week.beforeFees,row.netPnl+row.fees)
  assert.ok(Math.abs(week.netPnl - resultView.byCurrency[0].review.netPnl)<1e-6)
  assert.equal(resultView.byCurrency[0].unfinishedCycleFees,0)
  assert.equal(readFileSync(paperFile,'utf8'),before)
  assert.ok(!JSON.stringify(resultView).includes(crew))
  assert.doesNotMatch(JSON.stringify(resultView),/T000|P000|digest|ticketKey|9988\.HK/)
  assert.equal((await snapshot()).account.positions.length, 0)
  assert.equal((await action({ action: 'team-pilot-pause', pipeline })).status, 'paused')
  assert.equal(fake.state.submitted.length, 0)
  assert.ok(!JSON.stringify(report).includes(crew))
  for (const path of [auditFile, `${auditFile}.calls`]) {
    if (existsSync(path)) assert.ok(!readFileSync(path, 'utf8').includes(crew), 'crew credential must not reach audit')
  }
})
s.test('disk-only changes cannot leave stale team performance marked verified', async () => {
  const bytes=readFileSync(paperFile,'utf8')
  const changed=JSON.parse(bytes)
  changed.orders[0].pipeline='PL000009'
  const other=JSON.stringify(changed)
  try {
    writeFileSync(paperFile,other)
    const result=await evaluation()
    assert.equal(result.pilots?.rows?.[0]?.code,'UNVERIFIED','do not credit the old crew after a disk-only reassignment')
    assert.equal(result.code,'DIVERGED')
    assert.doesNotMatch(JSON.stringify(result),/netPnl|fees|PL000009|9988\.HK|digest/)
    const text=await app.tools.get('lb_observe').execute({view:'evaluation'}, {})
    assert.match(text,/磁盘.*核对/)
    assert.doesNotMatch(text,/净损益|相对现金|9988\.HK/)
    assert.equal(readFileSync(paperFile,'utf8'),other)
  } finally { writeFileSync(paperFile,bytes) }
  assert.equal((await evaluation()).pilots.rows[0].code,'VERIFIED')
})
s.test('browser can resume an empty expiry in the same slot, preserving quotas and fencing old approved tickets', async () => {
  time = Date.parse('2026-11-30T11:00:00+08:00')
  await action({ action: 'team-pilot-activate', pipeline, confirm: 'ACTIVATE_PAPER', digest: spec.digest })
  const before = await start()
  const first = before.cycle
  const stale = await action(propose(first, 'buy', 'fixture-expired'))
  await action(ticketAction(first, 'review', stale.ticketId))
  const body = { action: 'team-cycle-resume', pipeline, digest: spec.digest, fence: first.fence, confirm: 'RESUME_EMPTY_PAPER_CYCLE' }
  await refusal(body, 'TEAM_CYCLE_RESUME', desktopHeaders)
  time = first.leaseUntil
  const view = (await snapshot()).teamPilots[0]
  assert.equal(view.cycleWindow.state, 'resumable')
  assert.deepEqual(view.operatorTickets, [])
  gate.browser = false
  try { await refusal(body, 'BROWSER_OPERATOR_REQUIRED', desktopHeaders) } finally { gate.browser = true }
  await refusal({ ...body, confirm: 'ACTIVATE_PAPER' }, 'CONFIRM_REQUIRED', desktopHeaders)
  await refusal({ ...body, digest: '0'.repeat(64) }, 'TEAM_GENERATION', desktopHeaders)
  await refusal({ ...body, fence: first.fence - 1 }, 'TEAM_CYCLE_RESUME', desktopHeaders)
  const bytes = readFileSync(paperFile, 'utf8')
  const injected = JSON.parse(bytes)
  injected.orders.push({ id: 'DISK-ONLY-EXTERNAL', pipeline, symbol: '9988.HK', status: 'Canceled', createdAt: new Date(time - 1).toISOString() })
  try {
    writeFileSync(paperFile, JSON.stringify(injected))
    assert.equal((await snapshot()).teamPilots[0].cycleWindow.state, 'consumed')
    await refusal(body, 'TEAM_CYCLE_NOT_EMPTY', desktopHeaders)
  } finally { writeFileSync(paperFile, bytes) }
  const result = await action(body, desktopHeaders)
  assert.ok(result.cycle.fence > first.fence)
  assert.equal(result.cycle.slot, first.slot)
  assert.equal(result.cycle.endAt, first.endAt)
  assert.deepEqual(result.context.usage, before.context.usage)
  assert.deepEqual(result.context.remaining, before.context.remaining)
  assert.equal((await snapshot()).teamPilots[0].cycleWindow.state, 'running')
  await refusal(body, 'TEAM_CYCLE_RESUME', desktopHeaders)
  await refusal(ticketAction(result.cycle, 'execute', stale.ticketId), 'TEAM_STALE_TICKET', desktopHeaders)
  await finish(result.cycle)
  assert.equal((await snapshot()).teamPilots[0].cycleWindow.state, 'consumed')
  assert.equal(fake.state.submitted.length, 0)
})
s.test('closing a fixture crew removes its pilot from current performance without touching cash or orders',async()=>{
  const before=await evaluation()
  assert.equal(before.pilots.rows[0].code,'VERIFIED')
  const bytes=readFileSync(paperFile,'utf8')
  await action({action:'crew-close',crew:'CR000001'})
  const after=await evaluation()
  assert.deepEqual(after.pilots.rows,[])
  assert.deepEqual(after.pilots.excluded,[{pipeline,code:'NOT_ON_ROSTER',needsReconciliation:false}])
  assert.deepEqual(after.byCurrency,before.byCurrency)
  await action({action:'pipeline-create',pipeline:{name:'second',theme:'separate',pool:'short',capital:10000,currency:'HKD',symbols:['700.HK'],markets:['HK']}})
  await action({action:'crew-open',pipeline:'PL000002'})
  const changed=await evaluation()
  assert.deepEqual(changed.pilots.withoutPilot,['PL000002'])
  assert.deepEqual(changed.pilots.excluded,after.pilots.excluded)
  assert.deepEqual(changed.pilots.rows,[])
  assert.deepEqual(changed.byCurrency,before.byCurrency)
  const text=await app.tools.get('lb_observe').execute({view:'evaluation'}, {})
  assert.match(text,/已启用团队 PL000002 尚未登记本地模拟试点/)
  assert.match(text,/历史或停用试点 PL000001/)
  assert.doesNotMatch(text,/净损益|9988\.HK|700\.HK/)
  assert.equal(readFileSync(paperFile,'utf8'),bytes)
  assert.equal(fake.state.submitted.length+fake.state.cancelled.length,0)
})
try { await s.run() } finally { await app.stop(); await app.close(); fake.restore(); Date.now = realNow; cleanup() }
