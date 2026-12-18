// Exercise the real timer and credential worker, with an asynchronous tape
// boundary. No dependence on the local market calendar or an installed CLI.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as turn } from 'node:timers/promises'
import { probe } from './_release-probe.mjs'

const entry = new URL('../../index.js', import.meta.url).href
const host = new URL('../../lib/team/timed-research-host.js', import.meta.url).href
const worker = new URL('../../lib/team/research-credential-worker.js', import.meta.url).href
const url = new URL('./_release-probe.mjs', import.meta.url).href
function syntheticTape(tapes, drift) {
  return async (pipeline, mode, signal) => {
    tapes.push([pipeline, mode])
    await turn()
    signal.throwIfAborted()
    const fetchedAt = Date.now(), sec = Math.floor(fetchedAt / 1000) * 1000
    if (drift) probe.version = 'B'
    return { pipeline, mode, symbol:'2801.HK', source:'longbridge-cli-trades', session:'open',
      state:'recent', orderAuthority:false, windowMs:60000, fetchedAt, validUntil:sec + 58000,
      ticks:[sec - 1000, sec].map(at => ({ at, price:'20.70', volume:100, regular:true })) }
  }
}
const hooks = registerHooks({ resolve(name, context, next) {
  if ((context.parentURL === entry && name === './lib/team/research-tape.js') ||
      ([host, worker].includes(context.parentURL) && name === './research-release.js') ||
      (context.parentURL === worker && name === './research-windows-launch.js')) return { shortCircuit:true, url }
  return next(name, context)
} })
const { boot, cleanup } = await import('./_env.mjs').finally(() => hooks.deregister())
const { fake, seed, plan, draftList, dispose, runtime, waitFor, ok, prefix } = await import('./_timed-research.mjs')

try {
  for (const mode of ['paper', 'broker-paper']) for (const drift of [false, true]) {
    probe.reset()
    const tapes = []
    probe.readTape = syntheticTape(tapes, drift)
    const { config, pipeline, claims } = await seed(`tape-${mode}-${drift}`)
    const timedResearch = plan(pipeline, mode, 700)
    const reads = []
    const services = new Map([['credentials', { async readRecord(address) {
      reads.push(address)
      return { kind:'api-key', key:'synthetic-only' }
    } }]])
    const app = await boot({ ...config, timedResearch, researchRuntime:{ ...runtime, tapeSymbol:'2801.HK' } }, { services })
    try {
      if (mode === 'broker-paper') await ok(app.call(`${prefix}/mode`, { method:'POST', body:{ mode } }))
      const report = await waitFor(app, draftList(pipeline, mode), drift ? 'denied' : 'draft-recorded')
      const db = new DatabaseSync(claims, { readOnly:true })
      try {
        assert.deepEqual(db.prepare('SELECT task_id, slot_ms FROM one_shot_claim').all().map(r => [r.task_id, r.slot_ms]),
          [[timedResearch.taskId, timedResearch.slotMs]])
      } finally { db.close() }
      assert.deepEqual(tapes, [[pipeline, mode]])
      assert.equal(new Set(reads).size, 1)
      assert.equal(report.schedule.code, drift ? 'RESEARCH_RELEASE_UNAVAILABLE' : undefined)
      assert.deepEqual([probe.calls, reads.length, probe.launches.length, probe.readerCalls, probe.reviewerCalls,
        report.drafts.length, report.feedback.failed, report.feedback.noTrade],
      drift ? [2, 1, 0, 0, 0, 0, 1, 0] : [3, 3, 1, 1, 1, 1, 0, 1])
      console.log(mode, drift ? 'drift after tape' : 'stable', report.schedule.state)
    } finally { await dispose(app) }
  }
  assert.deepEqual(fake.state.submitted, [])
  assert.deepEqual(fake.state.cancelled, [])
} finally { fake.restore(); cleanup() }
