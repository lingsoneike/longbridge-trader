import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { suite } from '../unit/_harness.mjs'
import { boot, cleanup, gate, home } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { normalizeTeamSpec } from '../../lib/team/spec.js'
import { PaperLedger } from '../../lib/paper.js'

const day = 86400000
const initialTime = Date.parse('2026-11-30T10:00:00+08:00')
const realNow = Date.now
let time = initialTime
Date.now = () => time
const fake = installFakeBroker({ now: () => time })
const credentialsFile = join(home(), 'fake-quotes.json')
writeFileSync(credentialsFile, JSON.stringify({ appKey: 'fake-key', appSecret: 'fake-secret', accessToken: fakeToken() }))
const paperFile = join(home(), 'paper.json')
const stateFile = join(home(), 'state.json')
const dbFile = stateFile + '.teams.sqlite'
const raw = {
  apiVersion: 'team/v2', kind: 'TradingTeam', metadata: { pipeline: 'PL000001', generation: 1 },
  spec: {
    mode: 'paper', pool: 'short', currency: 'HKD', capital: 60000, symbols: ['9988.HK'],
    schedule: { timezone: 'Asia/Hong_Kong', everyMinutes: 30, pilotUntil: '2027-01-31T16:00:00+08:00' },
    runtime: { requireCycle: true, leaseSeconds: 300 },
    strategy: { version: 'fixture-v1', digest: 'a'.repeat(64) },
    risk: {
      maxOrderNotional: 10000, maxDailyNotional: 20000, maxOrdersPerDay: 2, maxOrdersPerCycle: 1,
      maxMarketDataAgeMs: 60000, minThesisChars: 4, minEvidence: 1,
    },
  },
}
const spec = normalizeTeamSpec(raw)
const config = {
  mode: 'paper', credentialsFile, paperFile, stateFile, teamPilotSpecs: [raw],
  useCli: false, publicQuotes: false, verifyEvidence: false, watchdogEnabled: false, stopLossPct: -0.0001,
}
let app = await boot(config)
const s = suite('blackbox-team-integrity')
let crew
const action = (name, fields = {}) => app.call('/api/longbridge-trader/action', {
  method: 'POST', body: { action: name, pipeline: spec.pipeline, ...fields },
})
async function ok(name, fields) {
  const response = await action(name, fields)
  assert.equal(response.status, 200, response.text)
  return response.json.data
}
const tool = (name, input) => app.tools.get(name).execute(input, {})
const activate = () => ok('team-pilot-activate', { digest: spec.digest, confirm: 'ACTIVATE_PAPER' })
const start = () => ok('team-cycle-start', { digest: spec.digest })
const paper = () => JSON.parse(readFileSync(paperFile, 'utf8'))
async function stop() {
  if (!app) return
  await app.stop()
  await app.close()
  app = null
}
async function buy(thesis) {
  const proposal = await tool('lb_propose', {
    role: 'short', pipeline: spec.pipeline, crew, symbol: '9988.HK', side: 'buy', quantity: 100,
    orderType: 'MO', thesis, confidence: 0.8, evidenceIds: ['E000001'], targetPrice: 100, stopPrice: 84,
  })
  const ticketId = String(proposal).match(/提案 (T\d+) 已创建/)?.[1]
  assert.ok(ticketId, String(proposal))
  await tool('lb_review', { ticketId, crew })
  return tool('lb_execute_ticket', { ticketId, crew })
}
function sqlite(sql) {
  const db = new DatabaseSync(dbFile)
  try { db.exec(sql) } finally { db.close() }
}

s.test('guard records a trusted reduce-only fill using the configured thresholds', async () => {
  await ok('pipeline-create', {
    pipeline: { name: 'pilot', theme: 'pilot', pool: 'short', capital: 60000, currency: 'HKD', symbols: ['9988.HK'], markets: ['HK'] },
  })
  const opened = await ok('crew-open')
  crew = opened.brief.match(/crew="([A-F0-9]+)"/)?.[1]
  assert.ok(crew)
  await activate()
  const { cycle } = await start()
  await tool('lb_evidence', {
    action: 'add', symbol: '9988.HK', crew, url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000001.pdf',
    title: '测试用公司公告', summary: '测试资料', direction: 'bullish', publishedAt: new Date(time).toISOString(),
  })
  assert.match(String(await buy('模拟测试普通买入')), /模拟/)
  const opening = paper().orders.at(-1)
  assert.ok(opening.teamIntentKey)
  assert.equal(opening.teamProtection, undefined)
  await ok('team-cycle-finish', { fence: cycle.fence })
  await ok('team-pilot-pause')
  await tool('lb_guard', { action: 'apply', crew, stopLossPct: -0.95 })
  const orders = paper().orders
  assert.equal(orders.length, 2)
  assert.equal(orders[1].teamProtection.source, 'guard')
  assert.equal(orders[1].teamIntentKey, undefined)
  const report = await ok('team-learn-report')
  assert.equal(report.quality.complete, true)
  assert.equal(report.episodes.length, 1)
  assert.deepEqual(report.episodes[0].strategy, raw.spec.strategy)
  assert.deepEqual(report.episodes[0].protectionEvents, [orders[1].teamProtection])
})

s.test('interrupted post-fill acknowledgement recovers only the durable fill, idempotently', async () => {
  time += day
  await activate()
  await start()
  sqlite(`CREATE TRIGGER test_fail_ack BEFORE UPDATE OF state ON execution_intents
          WHEN NEW.state='completed' BEGIN SELECT RAISE(ABORT, 'test interrupted acknowledgement'); END;`)
  try {
    await assert.rejects(() => buy('模拟测试成交持久化后中断'), /test interrupted acknowledgement/)
  } finally {
    sqlite('DROP TRIGGER test_fail_ack;')
  }
  const filled = paper().orders.at(-1)
  assert.equal(filled.status, 'Filled')
  assert.ok(filled.teamIntentKey)
  await stop()
  time += 30 * 60000
  app = await boot(config)
  const preview = await ok('team-recovery-plan')
  assert.equal(preview.ready, false)
  assert.equal(preview.candidates.length, 1)
  assert.equal(preview.candidates[0].orderId, filled.id)
  const confirm = 'RECONCILE_DURABLE_PAPER'
  assert.equal((await action('team-recovery-apply', { confirm, digest: '0'.repeat(64) })).status, 409)
  const original = readFileSync(paperFile, 'utf8')
  const altered = JSON.parse(original)
  altered.orders.at(-1).quantity += 100
  writeFileSync(paperFile, JSON.stringify(altered))
  try {
    const mismatched = await ok('team-recovery-plan')
    assert.equal(mismatched.candidates.length, 0)
    assert.ok(mismatched.issues.some(issue => issue.code === 'UNPROVEN_INTENT'))
    assert.equal((await action('team-recovery-apply', { confirm, digest: preview.digest })).status, 409)
  } finally {
    writeFileSync(paperFile, original)
  }
  gate.admitted = false
  try {
    assert.notEqual((await action('team-recovery-apply', { confirm, digest: preview.digest })).status, 200)
  } finally {
    gate.admitted = true
  }
  const recorded = await ok('team-recovery-apply', { confirm, digest: preview.digest })
  assert.equal(recorded.remaining, 0)
  assert.deepEqual(await ok('team-recovery-apply', { confirm, digest: preview.digest }), recorded)
  const inspected = await ok('team-pilot-inspect')
  assert.equal(inspected.state, 'ready-for-human-activation')
  assert.deepEqual(inspected.ledger, { issueCount: 0, recoverable: 0 })
  assert.equal(paper().orders.length, 3)
  await activate()
})

s.test('a missing ledger is not recreated and a verified backup restores the paused pilot', async () => {
  const saved = readFileSync(paperFile, 'utf8')
  const backup = paperFile + '.fixture-backup'
  await stop()
  renameSync(paperFile, backup)
  try {
    app = await boot(config)
    const plan = await ok('team-recovery-plan')
    assert.deepEqual(plan.issues, [{ code: 'PAPER_LEDGER_MISSING' }])
    assert.deepEqual(plan.candidates, [])
    assert.notEqual((await action('team-pilot-activate', { digest: spec.digest, confirm: 'ACTIVATE_PAPER' })).status, 200)
    assert.equal(existsSync(paperFile), false)
  } finally {
    await stop()
    renameSync(backup, paperFile)
  }
  app = await boot(config)
  assert.equal(readFileSync(paperFile, 'utf8'), saved)
  assert.equal((await ok('team-recovery-plan')).ready, true)
  assert.equal((await ok('team-pilot-inspect')).state, 'ready-for-human-activation')
})

s.test('a corrupt or mismatched ledger blocks opening and preserves the original file', async () => {
  const saved = readFileSync(paperFile, 'utf8')
  await stop()
  try {
    for (const invalid of ['broken test ledger', JSON.stringify({ ...JSON.parse(saved), orders: [], positions: {} })]) {
      writeFileSync(paperFile, invalid)
      app = await boot(config)
      assert.notEqual((await action('team-cycle-start', { digest: spec.digest })).status, 200)
      const inspected = await ok('team-pilot-inspect')
      assert.ok(inspected.blockers.includes('TEAM_PAPER_INTEGRITY'))
      assert.equal(inspected.state, 'blocked')
      assert.equal(readFileSync(paperFile, 'utf8'), invalid)
      await stop()
    }
  } finally {
    writeFileSync(paperFile, saved)
  }
  app = await boot(config)
  assert.equal((await ok('team-pilot-inspect')).state, 'ready-for-human-activation')
})

s.test('automatic experiment evaluation resumes on restart and manual freeze binds the preview', async () => {
  const end = time + 4 * day
  const input = {
    cutoff: new Date(time + day).toISOString(), endAt: new Date(end).toISOString(),
    digest: spec.digest, confirm: 'REGISTER_OBSERVATION_ONLY',
  }
  const automated = await ok('team-experiment-register', { ...input, label: 'automated', autoFreeze: true })
  const manual = await ok('team-experiment-register', { ...input, label: 'manual' })
  assert.notEqual((await action('team-experiment-evaluate', { id: automated.id })).status, 200)
  await stop()
  time = end + 60000
  app = await boot(config)
  const frozen = await ok('team-experiment-evaluate', { id: automated.id })
  assert.equal(frozen.autoFrozen, true)
  assert.equal(frozen.frozen, true)
  assert.equal(frozen.promotionAllowed, false)
  assert.equal(frozen.samples.train.length, 1)
  assert.deepEqual(frozen.strategy, raw.spec.strategy)
  const preview = await ok('team-experiment-evaluate', { id: manual.id })
  assert.equal(preview.frozen, false)
  const confirm = 'FREEZE_OBSERVATION_RESULT'
  assert.equal((await action('team-experiment-freeze', { id: manual.id, digest: '0'.repeat(64), confirm })).status, 409)
  const manualResult = await ok('team-experiment-freeze', { id: manual.id, digest: preview.snapshotDigest, confirm })
  assert.equal(manualResult.autoFrozen, false)
  assert.equal(manualResult.frozen, true)
  await stop()
  time += 60000
  app = await boot(config)
  assert.deepEqual(await ok('team-experiment-evaluate', { id: automated.id }), frozen)
  assert.deepEqual(await ok('team-experiment-evaluate', { id: manual.id }), manualResult)
  assert.equal(fake.state.submitted.length, 0)
  await stop()
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [
    'scripts/teamctl.mjs', ...args, '--db', dbFile, '--pipeline', spec.pipeline,
  ], { encoding: 'utf8' }))
  assert.deepEqual(cli('experiment-result', '--id', automated.id), frozen)
  assert.equal(cli('paper-recovery-plan', '--paper', paperFile, '--offline-backup').ready, true)
})

s.test('a write interrupted before persistence leaves an unresolved intent and cannot be replayed', async () => {
  time = Date.parse('2026-12-07T10:00:00+08:00')
  app = await boot(config)
  await activate()
  await start()
  const original = readFileSync(paperFile, 'utf8')
  const priorOrderCount = paper().orders.length
  const save = PaperLedger.prototype.save
  PaperLedger.prototype.save = function () {
    if (this.file === paperFile && this.state.orders.length > priorOrderCount) {
      throw new Error('test interrupted before durable paper write')
    }
    return save.call(this)
  }
  try {
    await assert.rejects(() => buy('模拟测试成交写盘前中断'), /test interrupted before durable paper write/)
  } finally {
    PaperLedger.prototype.save = save
  }
  assert.equal(readFileSync(paperFile, 'utf8'), original)
  await stop()
  time += 30 * 60000
  app = await boot(config)
  const plan = await ok('team-recovery-plan')
  assert.equal(plan.ready, false)
  assert.deepEqual(plan.candidates, [])
  assert.deepEqual(plan.issues.map(issue => issue.code), ['UNPROVEN_INTENT'])
  const confirm = 'RECONCILE_DURABLE_PAPER'
  assert.equal((await action('team-recovery-apply', { confirm, digest: plan.digest })).status, 409)
  assert.notEqual((await action('team-pilot-activate', { digest: spec.digest, confirm: 'ACTIVATE_PAPER' })).status, 200)
  assert.notEqual((await action('team-cycle-start', { digest: spec.digest })).status, 200)
  assert.deepEqual(await ok('team-recovery-plan'), plan)
  assert.equal(readFileSync(paperFile, 'utf8'), original)
  assert.equal(fake.state.submitted.length, 0)
})

try {
  await s.run()
} finally {
  await stop()
  fake.restore()
  Date.now = realNow
  cleanup()
}
