// A dedicated worker disappears between roles. Only the release measurements,
// credentials and native process are synthetic; the Host, claim and draft DBs
// survive an actual process exit. No credential, SDK or network service needed.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const host = new URL('../../lib/team/timed-research-host.js', import.meta.url).href
const worker = new URL('../../lib/team/research-credential-worker.js', import.meta.url).href
const url = new URL('./_release-probe.mjs', import.meta.url).href
const hooks = registerHooks({ resolve(name, context, next) {
  if (([host, worker].includes(context.parentURL) && name === './research-release.js') ||
      (context.parentURL === worker && name === './research-windows-launch.js')) return { shortCircuit:true, url }
  return next(name, context)
} })
const { boot, home, cleanup } = await import('./_env.mjs').finally(() => hooks.deregister())
const { seed, plan, draftList, action, ok, dispose, runtime, fake, waitFor } = await import('./_timed-research.mjs')
const { probe } = await import(url)
let reads = 0
const services = new Map([['credentials', { async readRecord() {
  reads++
  return { kind:'api-key', key:'synthetic-only' }
} }]])
const totals = () => [probe.calls, reads, probe.launches.length, probe.readerCalls, probe.reviewerCalls]
const begin = (config, timedResearch) => boot({ ...config, researchRuntime:runtime, timedResearch }, { services })
const root = home()
const now = Date.now

function rows(path) {
  const db = new DatabaseSync(path, { readOnly:true })
  try {
    return db.prepare('SELECT task_id, slot_ms, claimed_at_ms FROM one_shot_claim ORDER BY slot_ms')
      .all().map(row => [row.task_id, row.slot_ms, row.claimed_at_ms])
  } finally { db.close() }
}

try {
  if (process.argv[2] === '--interrupt-reader') {
    const { config, pipeline, claims } = await seed('private-cold')
    const slot = plan(pipeline, 'paper', 650)
    probe.workerHooks.afterReader = () => {
      assert.deepEqual(totals(), [3, 1, 1, 1, 0])
      assert.equal(probe.launches[0].runtimePin.identity.version, 'A')
      writeFileSync(join(process.env.TEMP, 'slot.json'), JSON.stringify({ config, pipeline, claims, slot }), { flag:'wx' })
      process.exit(74)
    }
    await begin(config, slot)
    await delay(6000)
    assert.fail('did not enter reader')
  }
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--interrupt-reader'], {
    windowsHide:true, timeout:15000, stdio:'inherit', env:{ HOME:root, USERPROFILE:root, TEMP:root, TMP:root,
      TMPDIR:root, ELECTRON_RUN_AS_NODE:'1', SystemRoot:process.env.SystemRoot },
  })
  assert.equal(child.status, 74)
  const { config, pipeline, claims, slot } = JSON.parse(readFileSync(join(root, 'slot.json'), 'utf8'))
  const before = readFileSync(claims)
  const list = draftList(pipeline, 'paper')
  const old = rows(claims)
  assert.equal(old.length, 1)
  assert.deepEqual(old[0].slice(0, 2), [slot.taskId, slot.slotMs])
  for (const [version, delta] of [['B', -60000], ['A', 240000], ['B', 300000]]) {
    probe.version = version
    probe.failAt = 1 // old slot must win even over failed release measurement
    Date.now = () => slot.slotMs + delta
    const app = await begin(config, slot)
    try {
      const report = await ok(action(app, list))
      assert.deepEqual(report.schedule, { slotMs:slot.slotMs, state:'duplicate' })
      assert.deepEqual(report.drafts, [])
      assert.equal(report.feedback.unknown, 1)
      assert.equal(report.feedback.noTrade + report.feedback.failed + report.feedback.insufficientData, 0)
      assert.deepEqual(totals(), [0, 0, 0, 0, 0])
    } finally { await dispose(app); Date.now = now }
    assert.deepEqual(readFileSync(claims), before)
  }
  probe.failAt = 0
  const next = plan(pipeline, 'paper', 650)
  const app = await begin(config, next)
  try {
    const report = await waitFor(app, list, 'draft-recorded')
    assert.equal(report.drafts.length, 1)
    assert.deepEqual(totals(), [3, 2, 1, 1, 1])
    const post = rows(claims)
    assert.equal(post.length, 2)
    assert.deepEqual(post[0], old[0])
    assert.deepEqual(post[1].slice(0, 2), [slot.taskId, next.slotMs])
    assert.equal(probe.launches[0].runtimePin.identity.version, 'B')
  } finally { await dispose(app) }
  assert.deepEqual(fake.state.submitted, [])
  assert.deepEqual(fake.state.cancelled, [])
  console.log('Dedicated cold restart: A interrupted, B/A/B old slot unknown without retry, new B claimed once')
} finally {
  Date.now = now
  fake.restore()
  cleanup()
  assert(!existsSync(root))
}
