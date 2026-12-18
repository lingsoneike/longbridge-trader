// Only this isolated test process substitutes the release probe. Host and its
// credential worker share the probe's pin registry; the worker still performs
// its own independent check before launch.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { suite } from '../unit/_harness.mjs'

const parents = new Set([
  new URL('../../lib/team/timed-research-host.js', import.meta.url).href,
  new URL('../../lib/team/research-credential-worker.js', import.meta.url).href,
])
const hooks = registerHooks({ resolve(name, context, next) {
  if (!parents.has(context.parentURL) || name !== './research-release.js') return next(name,context)
  return {shortCircuit:true, url:new URL('./_release-probe.mjs',import.meta.url).href}
} })
const { boot, cleanup } = await import('./_env.mjs').finally(()=>hooks.deregister())
const { key, fake, dispose, seed, plan, draftList, activity, waitFor, runtime } = await import('./_timed-research.mjs')
const { probe } = await import('./_release-probe.mjs')
const s = suite('timed-research-records')

for (const kind of ['rules','tape']) s.test(`${kind} mismatch after arming consumes one slot, never reads a credential or retries`, async () => {
  const { config, pipeline, claims } = await seed(`drift-${kind}`)
  let reads = 0
  const services = new Map([['credentials',{ readRecord() { reads++ } }]])
  const researchRuntime = kind === 'rules' ? runtime : {...runtime,tapeSymbol:'2801.HK'}
  const input = {...config,researchRuntime,timedResearch:plan(pipeline,'paper',500)}
  probe.calls = 0
  probe.failAt = 2
  const app = await boot(input,{ services })
  try {
    await activity(app,'paper',pipeline,'armed')
    assert.equal(probe.calls,1)
    const result = await waitFor(app,draftList(pipeline,'paper'),'denied')
    assert.equal(result.schedule.code,'RESEARCH_RELEASE_UNAVAILABLE')
    assert.deepEqual(result.drafts,[])
    assert.equal(result.feedback.failed,1)
    await activity(app,'paper',pipeline,'denied','release')
  } finally { await dispose(app); probe.failAt = 0 }
  const restarted = await boot(input,{ services })
  try { await activity(restarted,'paper',pipeline,'duplicate') } finally { await dispose(restarted) }
  assert.equal(probe.calls,2)
  assert.equal(reads,0)
  const db = new DatabaseSync(claims,{readOnly:true})
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM one_shot_claim').get().n,1) } finally { db.close() }
})

for (const failure of ['missing', 'revoke', 'store-error']) s.test(`dedicated record ${failure} denies after claim without leaking details`, async () => {
  probe.calls = 0
  const { config, pipeline, claims } = await seed(`private-${failure}`)
  const list = draftList(pipeline, 'paper')
  const events = new EventEmitter()
  let reads = 0, other = 0, observed
  const services = new Map([[key, { runResearch() { other++ } }], ['credentials', {
    resolve() { other++ },
    async readRecord(address) {
      reads++
      observed = address
      if (failure === 'store-error') throw Error('private-store-error')
      if (failure === 'revoke') {
        events.emit('credentials/record-updated', address)
        return { kind: 'api-key', key: 'fixture-only' }
      }
    },
  }]])
  const timedResearch = plan(pipeline, 'paper', 300)
  const app = await boot({ ...config, researchRuntime: runtime, timedResearch }, { services, events })
  try {
    events.emit('credentials/record-updated', 'unrelated/plugin')
    const result = await waitFor(app, list, 'denied')
    assert.deepEqual(result.drafts, [])
    assert.equal(result.feedback.total, 1)
    assert.equal(result.feedback[failure === 'revoke' ? 'stopped' : 'failed'], 1)
    assert(!JSON.stringify(result).includes('private-store-error'))
    assert.equal(result.schedule.code, failure === 'revoke' ? 'RESEARCH_STOPPED' : 'RESEARCH_CREDENTIAL_UNAVAILABLE')
    await activity(app,'paper',pipeline,failure === 'revoke' ? 'stopped' : 'credential')
    assert.equal(probe.calls,2)
    assert.equal(reads, 1)
    assert.equal(other, 0)
    assert.match(observed, /^longbridge-trader\/research-paper-pl\d{6,32}-[a-f0-9]{64}$/u)
    assert(!JSON.stringify(result).includes(observed))
    const db = new DatabaseSync(claims, { readOnly: true })
    try { assert.equal(db.prepare('SELECT count(*) AS n FROM one_shot_claim').get().n, 1) } finally { db.close() }
  } finally { await dispose(app) }
  assert.equal(events.listenerCount('credentials/record-updated'), 0)
})

try {
  await s.run()
  assert.deepEqual(fake.state.submitted, [])
  assert.deepEqual(fake.state.cancelled, [])
} finally { fake.restore(); cleanup() }
