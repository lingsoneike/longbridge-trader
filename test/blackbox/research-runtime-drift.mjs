// Offline-only identity drift and asynchronous handoff checks for dedicated
// timed research. The release module and the native launcher are substituted
// only inside this test process; production modules stay pinned.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { suite } from '../unit/_harness.mjs'

const hostUrl = new URL('../../lib/team/timed-research-host.js', import.meta.url).href
const workerUrl = new URL('../../lib/team/research-credential-worker.js', import.meta.url).href
const probeUrl = new URL('./_release-probe.mjs', import.meta.url).href
const hooks = registerHooks({ resolve(name, context, next) {
  if (context.parentURL === hostUrl && name === './research-release.js') return { shortCircuit: true, url: probeUrl }
  if (context.parentURL === workerUrl && name === './research-release.js') return { shortCircuit: true, url: probeUrl }
  if (context.parentURL === workerUrl && name === './research-windows-launch.js') return { shortCircuit: true, url: probeUrl }
  return next(name, context)
} })
const { boot, cleanup } = await import('./_env.mjs').finally(() => hooks.deregister())
const { key, fake, dispose, seed, plan, draftList, activity, waitFor, runtime, ok, action, prefix } =
  await import('./_timed-research.mjs')
const { probe } = await import('./_release-probe.mjs')
const s = suite('research-runtime-drift')

const claimCount = path => {
  if (!existsSync(path)) return 0
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='one_shot_claim'").get()
      ? db.prepare('SELECT count(*) AS n FROM one_shot_claim').get().n : 0
  } finally { db.close() }
}
const stopRequest = ({ mode, pipeline, schedule: { slotMs, stopRef } }) =>
  ({ action: 'research-slot-stop', mode, pipeline, slotMs, stopRef, confirm: 'STOP_RESEARCH_SLOT' })
const credentialStore = reads => ({
  async readRecord(address) {
    reads.push(address)
    return { kind: 'api-key', key: 'fixture-only' }
  },
})
const deferred = () => Promise.withResolvers()

for (const mode of ['paper', 'broker-paper']) s.test(`${mode}: dedicated rules research launches only the pinned native worker once`, async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed(`drift-success-${mode}`)
  const reads = []
  const timedResearch = plan(pipeline, mode, 500)
  const list = draftList(pipeline, mode)
  const app = await boot({ ...config, researchRuntime: runtime, timedResearch },
    { services: new Map([['credentials', credentialStore(reads)]]) })
  try {
    if (mode === 'broker-paper') await ok(app.call(`${prefix}/mode`, { method: 'POST', body: { mode } }))
    const result = await waitFor(app, list, 'draft-recorded')
    assert.equal(result.drafts.length, 1)
    assert.equal(result.feedback.total, 1)
    assert.equal(probe.calls, 3)
    assert.equal(probe.readerCalls, 1)
    assert.equal(probe.reviewerCalls, 1)
    assert.equal(probe.launches.length, 1)
    assert.equal(probe.launches[0].runtimePin.identity.version, 'A')
    assert.match(reads[0], new RegExp(`^longbridge-trader/research-${mode}-${pipeline.toLowerCase()}-[a-f0-9]{64}$`, 'u'))
    assert.equal(reads.length, 2)
    assert.equal(claimCount(claims), 1)
    assert.equal(app.tools.has('lb_execute_ticket'), false)
    assert.deepEqual((await ok(app.call(`${prefix}/snapshot`))).orders.rows, [])
    const activityData = await activity(app, mode, pipeline, 'draft-recorded')
    assert.equal(activityData.rows[0].schedule.state, 'draft-recorded')
  } finally { await dispose(app) }
})

s.test('mode switch while release measurement waits never arms, claims, reads or launches', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('drift-wait-mode')
  const reads = []
  const timedResearch = plan(pipeline, 'paper', 5000)
  const list = draftList(pipeline, 'paper')
  const entered = deferred(), release = deferred()
  probe.hook = async (scope, previous, call) => {
    if (call !== 1) return
    entered.resolve()
    await release.promise
  }
  const app = await boot({ ...config, researchRuntime: runtime, timedResearch },
    { services: new Map([['credentials', credentialStore(reads)]]) })
  try {
    await entered.promise
    await ok(app.call(`${prefix}/mode`, { method: 'POST', body: { mode: 'broker-paper' } }))
    release.resolve()
    await delay(30)
    assert.equal(probe.calls, 1)
    assert.equal(probe.launches.length, 0)
    assert.equal(probe.readerCalls + probe.reviewerCalls, 0)
    assert.deepEqual(reads, [])
    assert.equal(claimCount(claims), 0)
    assert.equal(existsSync(claims), false)
    await ok(app.call(`${prefix}/mode`, { method: 'POST', body: { mode: 'paper' } }))
    const data = await ok(action(app, list))
    assert.equal(data.schedule.state, 'mode-mismatch')
    assert.deepEqual(data.drafts, [])
    assert.equal(data.feedback, null)
  } finally { release.resolve(); await dispose(app) }
  assert.equal(existsSync(claims), false)
})

s.test('credential record change while release measurement waits never arms or leaks', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('drift-wait-credential')
  const reads = []
  const events = new EventEmitter()
  let observedKey
  const timedResearch = plan(pipeline, 'paper', 5000)
  const entered = deferred(), release = deferred()
  probe.hook = async (scope, previous, call) => {
    if (call !== 1) return
    observedKey = scope.key
    entered.resolve()
    await release.promise
  }
  const app = await boot({ ...config, researchRuntime: runtime, timedResearch },
    { services: new Map([['credentials', credentialStore(reads)]]), events })
  try {
    await entered.promise
    assert.match(observedKey, /^longbridge-trader\/research-paper-pl\d{6,32}-[a-f0-9]{64}$/u)
    events.emit('credentials/record-updated', observedKey)
    release.resolve()
    await delay(30)
    const data = await ok(action(app, draftList(pipeline, 'paper')))
    assert.equal(data.schedule.state, 'credential-changed')
    assert.equal(probe.calls, 1)
    assert.equal(probe.launches.length, 0)
    assert.deepEqual(reads, [])
    assert.equal(claimCount(claims), 0)
    assert.equal(existsSync(claims), false)
    assert.deepEqual(data.drafts, [])
    assert.equal(data.feedback, null)
    assert(!JSON.stringify(data).includes(observedKey))
  } finally { release.resolve(); await dispose(app) }
  assert.equal(events.listenerCount('credentials/record-updated'), 0)
})

s.test('a stop recorded by another Host while measurement waits wins over the waiting Host', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('drift-wait-stop')
  const reads = []
  const timedResearch = plan(pipeline, 'paper', 10000)
  const list = draftList(pipeline, 'paper')
  const entered = deferred(), release = deferred()
  probe.hook = async (scope, previous, call) => {
    if (call !== 1) return
    entered.resolve()
    await release.promise
  }
  const services = new Map([['credentials', credentialStore(reads)]])
  const first = await boot({ ...config, researchRuntime: runtime, timedResearch }, { services })
  let second
  try {
    await entered.promise
    second = await boot({ ...config, researchRuntime: runtime, timedResearch }, { services })
    const armed = await waitFor(second, list, 'armed')
    await ok(action(second, stopRequest(armed)))
    release.resolve()
    await delay(30)
    const waiting = await ok(action(first, list))
    assert.equal(waiting.schedule.state, 'operator-stopped')
    assert.equal(waiting.feedback, null)
    assert.deepEqual(waiting.drafts, [])
    assert.equal(probe.calls, 2)
    assert.equal(probe.launches.length, 0)
    assert.deepEqual(reads, [])
    assert.equal(claimCount(claims), 0)
  } finally { release.resolve(); if (second) await dispose(second); await dispose(first) }
})

s.test('a failed delayed measurement cannot overwrite a slot already claimed by another Host', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('drift-wait-claimed')
  const reads = []
  const timedResearch = plan(pipeline, 'paper', 800)
  const list = draftList(pipeline, 'paper')
  probe.failAt = 1
  const entered = deferred(), release = deferred()
  probe.hook = async (scope, previous, call) => {
    if (call !== 1) return
    entered.resolve()
    await release.promise
  }
  const services = new Map([['credentials', credentialStore(reads)]])
  const first = await boot({ ...config, researchRuntime: runtime, timedResearch }, { services })
  let second
  try {
    await entered.promise
    second = await boot({ ...config, researchRuntime: runtime, timedResearch }, { services })
    const recorded = await waitFor(second, list, 'draft-recorded')
    assert.equal(recorded.drafts.length, 1)
    assert.equal(claimCount(claims), 1)
    assert.equal(probe.launches.length, 1)
    assert.equal(probe.readerCalls, 1)
    assert.equal(probe.reviewerCalls, 1)
    assert.equal(reads.length, 2)
    release.resolve()
    await delay(30)
    const waiting = await ok(action(first, list))
    assert.equal(waiting.schedule.state, 'duplicate')
    assert.equal(waiting.schedule.code, undefined)
    assert.equal(waiting.feedback.awaiting, 0)
    assert.equal(waiting.feedback.failed, 0)
    assert.equal(waiting.feedback.insufficientData, 0)
    assert.equal(waiting.feedback.more, false)
    assert.deepEqual(waiting.drafts, recorded.drafts)
    assert.equal(claimCount(claims), 1)
    assert.equal(probe.launches.length, 1)
    assert.equal(probe.readerCalls, 1)
    assert.equal(probe.reviewerCalls, 1)
    assert.equal(reads.length, 2)
  } finally { release.resolve(); if (second) await dispose(second); await dispose(first); probe.failAt = 0 }
})

s.test('drift while armed consumes one claim without launching, reading a credential or recording a draft', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('drift-preclaim')
  const reads = []
  const timedResearch = plan(pipeline, 'paper', 600)
  const list = draftList(pipeline, 'paper')
  const app = await boot({ ...config, researchRuntime: runtime, timedResearch },
    { services: new Map([['credentials', credentialStore(reads)]]) })
  try {
    await waitFor(app, list, 'armed')
    probe.version = 'B'
    const result = await waitFor(app, list, 'denied')
    assert.equal(result.schedule.code, 'RESEARCH_RELEASE_UNAVAILABLE')
    assert.deepEqual(result.drafts, [])
    assert.equal(result.feedback.failed, 1)
    assert.equal(result.feedback.stopped, 0)
    assert.equal(result.feedback.noTrade, 0)
    assert.equal(claimCount(claims), 1)
    assert.equal(probe.calls, 1)
    assert.equal(probe.launches.length, 0)
    assert.equal(probe.readerCalls + probe.reviewerCalls, 0)
    assert.deepEqual(reads, [])
  } finally { probe.version = 'A'; await dispose(app) }
})

s.test('an observed release change stays invalid after A is restored before the next checkpoint', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('drift-restored')
  const reads = []
  const timedResearch = plan(pipeline, 'paper', 400)
  const list = draftList(pipeline, 'paper')
  probe.workerHooks = { beforeReader: (request, launch) => {
    probe.version = 'B'
    assert.throws(() => launch.runtimePin.assertCurrent(), { code: 'RESEARCH_RELEASE_UNAVAILABLE' })
    probe.version = 'A'
  } }
  const app = await boot({ ...config, researchRuntime: runtime, timedResearch },
    { services: new Map([['credentials', credentialStore(reads)]]) })
  try {
    await waitFor(app, list, 'armed')
    const result = await waitFor(app, list, 'denied')
    assert.equal(result.schedule.code, 'RESEARCH_RELEASE_UNAVAILABLE')
    assert.deepEqual(result.drafts, [])
    assert.equal(result.feedback.failed, 1)
    assert.equal(result.feedback.stopped, 0)
    assert.equal(claimCount(claims), 1)
    assert.equal(reads.length, 1)
    assert.equal(probe.launches.length, 1)
    assert.equal(probe.readerCalls, 0)
    assert.equal(probe.reviewerCalls, 0)
    assert.equal(probe.version, 'A')
  } finally { probe.version = 'A'; await dispose(app) }
})

s.test('release drift while the credential is being read prevents launch and draft', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('drift-credential-io')
  const reads = []
  const timedResearch = plan(pipeline, 'paper', 400)
  const list = draftList(pipeline, 'paper')
  const service = {
    async readRecord(address) {
      reads.push(address)
      probe.version = 'B'
      return { kind: 'api-key', key: 'fixture-only' }
    },
  }
  const app = await boot({ ...config, researchRuntime: runtime, timedResearch },
    { services: new Map([['credentials', service]]) })
  try {
    await waitFor(app, list, 'armed')
    const result = await waitFor(app, list, 'denied')
    assert.equal(result.schedule.code, 'RESEARCH_RELEASE_UNAVAILABLE')
    assert.deepEqual(result.drafts, [])
    assert.equal(result.feedback.failed, 1)
    assert.equal(result.feedback.stopped, 0)
    assert.equal(claimCount(claims), 1)
    assert.equal(reads.length, 1)
    assert.equal(probe.launches.length, 0)
    assert.equal(probe.readerCalls + probe.reviewerCalls, 0)
  } finally { probe.version = 'A'; await dispose(app) }
})

const roleStages = [
  ['beforeReader', 0, 0],
  ['afterReader', 1, 0],
  ['beforeReviewer', 1, 0],
  ['afterReviewer', 1, 1],
  ['afterDecision', 1, 1],
  ['beforeResult', 1, 1],
]
for (const [stage, readers, reviewers] of roleStages) s.test(`release drift at ${stage} aborts the handoff without recording a draft`, async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed(`drift-${stage}`)
  const reads = []
  const timedResearch = plan(pipeline, 'paper', 400)
  const list = draftList(pipeline, 'paper')
  probe.workerHooks = { [stage]: () => { probe.version = 'B' } }
  const app = await boot({ ...config, researchRuntime: runtime, timedResearch },
    { services: new Map([['credentials', credentialStore(reads)]]) })
  try {
    await waitFor(app, list, 'armed')
    const result = await waitFor(app, list, 'denied')
    assert.equal(result.schedule.code, 'RESEARCH_RELEASE_UNAVAILABLE')
    assert.deepEqual(result.drafts, [])
    assert.equal(result.feedback.failed, 1)
    assert.equal(result.feedback.stopped, 0)
    assert.equal(claimCount(claims), 1)
    assert.equal(reads.length, 1)
    assert.equal(probe.launches.length, 1)
    assert.equal(probe.readerCalls, readers)
    assert.equal(probe.reviewerCalls, reviewers)
  } finally { probe.version = 'A'; await dispose(app) }
})

s.test('upgrade/rollback A-B-A keeps one row per slot, old round silent and new slots independent', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('drift-slot-history')
  const oldSlot = plan(pipeline, 'paper', 1500)
  const oldList = draftList(pipeline, 'paper')
  const reads = []
  const services = new Map([['credentials', credentialStore(reads)]])
  const first = await boot({ ...config, researchRuntime: runtime, timedResearch: oldSlot }, { services })
  try {
    const armed = await waitFor(first, oldList, 'armed')
    await ok(action(first, stopRequest(armed)))
    const stopped = await ok(action(first, oldList))
    assert.equal(stopped.schedule.state, 'operator-stopped')
    assert.equal(existsSync(`${config.stateFile}.research-claims.sqlite`), true)
  } finally { await dispose(first) }
  const originalNow = Date.now
  try {
    probe.version = 'B'
    Date.now = () => oldSlot.slotMs - 60000
    const rolled = await boot({ ...config, researchRuntime: runtime, timedResearch: oldSlot }, { services })
    try {
      const data = await ok(action(rolled, oldList))
      assert.equal(data.schedule.state, 'operator-stopped')
      assert.equal(claimCount(claims), 0)
      assert.equal(probe.launches.length, 0)
      assert.deepEqual(reads, [])
      assert.deepEqual(data.drafts, [])
    } finally { await dispose(rolled) }
  } finally { Date.now = originalNow }
  const runtimeB = { ...runtime, release: 'c'.repeat(32), sha256: 'd'.repeat(64) }
  const nextSlot = plan(pipeline, 'paper', 700)
  if (nextSlot.slotMs <= oldSlot.slotMs) nextSlot.slotMs = oldSlot.slotMs + 300
  probe.version = 'B'
  const nextB = await boot({ ...config, researchRuntime: runtimeB, timedResearch: nextSlot }, { services })
  try {
    const recorded = await waitFor(nextB, oldList, 'draft-recorded')
    assert.equal(recorded.drafts.length, 1)
    assert.equal(recorded.schedule.slotMs, nextSlot.slotMs)
    assert.equal(claimCount(claims), 1)
    assert.equal(probe.launches.length, 1)
    assert.equal(probe.launches[0].runtimePin.identity.version, 'B')
    assert.equal(probe.readerCalls, 1)
    assert.equal(probe.reviewerCalls, 1)
    assert.equal(reads.length, 2)
    assert.match(reads[0], /^longbridge-trader\/research-paper-pl\d{6,32}-[a-f0-9]{64}$/u)
  } finally { await dispose(nextB) }
  probe.version = 'A'
  const thirdSlot = plan(pipeline, 'paper', 700)
  const nextA = await boot({ ...config, researchRuntime: runtime, timedResearch: thirdSlot }, { services })
  try {
    const recorded = await waitFor(nextA, oldList, 'draft-recorded')
    assert.equal(recorded.drafts.length, 2)
    assert.equal(recorded.schedule.slotMs, thirdSlot.slotMs)
    assert.equal(claimCount(claims), 2)
    assert.equal(probe.launches.length, 2)
    assert.equal(probe.launches[1].runtimePin.identity.version, 'A')
    assert.equal(probe.readerCalls, 2)
    assert.equal(probe.reviewerCalls, 2)
    assert.equal(reads.length, 4)
    assert.notEqual(reads[0], reads[2])
  } finally { await dispose(nextA) }
  const db = new DatabaseSync(claims, { readOnly: true })
  try {
    const rows = db.prepare('SELECT task_id, slot_ms, count(*) AS n FROM one_shot_claim GROUP BY task_id, slot_ms ORDER BY slot_ms').all()
    assert.equal(rows.length, 2)
    assert.deepEqual(rows.map(row => [row.task_id, row.slot_ms, row.n]),
      [[nextSlot.taskId, nextSlot.slotMs, 1], [thirdSlot.taskId, thirdSlot.slotMs, 1]])
    assert.equal(db.prepare('SELECT count(*) AS n FROM research_stop').get().n, 1)
  } finally { db.close() }
  const restart = await boot({ ...config, researchRuntime: runtime, timedResearch: thirdSlot }, { services })
  try {
    const data = await ok(action(restart, oldList))
    assert.equal(data.schedule.state, 'duplicate')
    assert.equal(claimCount(claims), 2)
    assert.equal(probe.launches.length, 2)
    assert.equal(reads.length, 4)
  } finally { await dispose(restart) }
})

s.test('a release denial remains a scoped teacher diagnostic and leaves non-research views usable', async () => {
  probe.reset()
  const { config, pipeline, claims } = await seed('drift-diagnostic')
  const reads = []
  const timedResearch = plan(pipeline, 'paper', 5000)
  const list = draftList(pipeline, 'paper')
  probe.failAt = 1
  const app = await boot({ ...config, researchRuntime: runtime, timedResearch },
    { services: new Map([['credentials', credentialStore(reads)]]) })
  try {
    const waited = await waitFor(app, list, 'denied')
    assert.equal(waited.schedule.code, 'RESEARCH_RELEASE_UNAVAILABLE')
    const denied = await activity(app, 'paper', pipeline, 'denied', 'release')
    assert.equal(denied.rows[0].schedule.reason, 'release')
    assert(!JSON.stringify(denied).includes('fixture-only'))
    assert.equal(claimCount(claims), 0)
    assert.equal(probe.launches.length, 0)
    assert.deepEqual(reads, [])
    const snapshot = await ok(app.call(`${prefix}/snapshot`))
    assert.deepEqual(snapshot.tickets, [])
    assert.deepEqual(snapshot.orders.rows, [])
    assert.deepEqual(snapshot.teamActivity, denied)
    assert.equal(app.tools.has('lb_execute_ticket'), false)
    const observe = app.tools.get('lb_observe')
    for (const view of ['health', 'report', 'watch']) {
      const result = await observe.execute({ view, format: 'json' }, {})
      const parsed = JSON.parse(result)
      assert.equal(parsed.ok, true)
      assert.equal(typeof parsed.data, 'object')
    }
  } finally { await dispose(app); probe.failAt = 0 }
})

try {
  await s.run()
  assert.deepEqual(fake.state.submitted, [])
  assert.deepEqual(fake.state.cancelled, [])
} finally { fake.restore(); cleanup() }
