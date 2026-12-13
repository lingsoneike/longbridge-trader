import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { createCollaboration } from '../../lib/team/collaboration.js'
import { createKnowledgeReferences } from '../../lib/team/knowledge-references.js'
import { createKnowledgeStore } from '../../lib/team/knowledge-store.js'
import { suite } from './_harness.mjs'

const s = suite('team collaboration orchestration')
const scope = id => ({ key: `${id}:paper:v1`, owner: 'CR000004' })
async function until(fn, predicate = Boolean) {
  for (let i = 0; i < 150; i++) {
    const value = fn()
    if (predicate(value)) return value
    await delay(10)
  }
  assert.fail('collaboration did not settle')
}

s.test('one active run, five real distinct handles, ordered handoffs and safe projection', async () => {
  let release
  const first = new Promise(resolve => { release = resolve })
  const prompts = []
  const host = { async run({ prompt, onAgent }) {
    const index = prompts.push(prompt)
    onAgent(`agent_fixture_${index}`)
    if (index === 1) await first
    return `交接 ${index} Bearer FakeExample1234`
  } }
  const app = createCollaboration({ host, eligible: scope, collect: async id => ({ pipeline: id, symbols: ['2801.HK'] }) })
  assert.equal(app.view('PL000005').run, null)
  const firstRun = app.start('PL000005')
  try {
    assert.deepEqual(app.start('PL000005'), firstRun)
    assert.ok(!app.view('PL000002').available)
    assert.throws(() => app.start('PL000002'), { code: 'COLLABORATION_UNAVAILABLE' })
    const live = await until(() => app.view('PL000005').run, run => Boolean(run.roles[0].agentId))
    assert.deepEqual(live.roles.map(x => x.state), ['running', 'queued', 'queued', 'queued', 'queued'])
    release()
    const done = await until(() => app.view('PL000005').run, run => run.state === 'done')
    assert.deepEqual(done.roles.map(x => x.role), ['lead', 'researcher', 'trader', 'risk', 'inspector'])
    assert.equal(new Set(done.roles.map(x => x.agentId)).size, 5)
    assert.match(prompts[1], /交接 1 Bearer \*\*\*/)
    assert.ok(!JSON.stringify(done).includes('FakeExample1234'))
    assert.equal(done.events.filter(x => x.label === '摘要已完成交接').length, 5)
    done.roles[0].output = 'modified clone'
    assert.notEqual(app.view('PL000005').run.roles[0].output, done.roles[0].output)
  } finally {
    release()
    await app.close()
  }
})

s.test('reused identity fails closed and does not launch the later roles', async () => {
  let calls = 0
  const app = createCollaboration({ eligible: scope, collect: () => ({}), host: { async run({ onAgent }) {
    calls++
    onAgent('reused_agent_id')
    return 'first result'
  } } })
  app.start('PL000005')
  const run = await until(() => app.view('PL000005').run, x => x.state === 'failed')
  assert.equal(calls, 2)
  assert.deepEqual(run.roles.map(row => row.state), ['done', 'failed', 'skipped', 'skipped', 'skipped'])
  assert.equal(run.roles[1].agentId, undefined)
})

for (const change of ['mode/team', 'knowledge withdrawal']) s.test(`${change} hides the prior run and stops handoff`, async () => {
  let live = { key: 'mode:paper', owner: 'original-team' }
  let calls = 0
  let release
  const held = new Promise(resolve => { release = resolve })
  const app = createCollaboration({ eligible: () => live, collect: () => ({}), host: { async run({ onAgent }) {
    calls++
    onAgent('held_agent_id')
    await held
    return 'result'
  } } })
  app.start('PL000005')
  try {
    await until(() => calls)
    live = change === 'knowledge withdrawal'
      ? { ...live, key: 'mode:paper;knowledge:withdrawn' }
      : { key: 'mode:broker-paper', owner: 'next-team' }
    assert.equal(app.view('PL000005').run, null)
    assert.throws(() => app.start('PL000005'), { code: 'COLLABORATION_UNAVAILABLE' })
    release()
    await until(() => app.view('PL000005').available)
    assert.equal(calls, 1)
    assert.equal(app.view('PL000005').run, null)
  } finally { release(); await app.close() }
})

s.test('unavailable native host and disabled pipeline never run', () => {
  const noHost = createCollaboration({ host: null, eligible: scope, collect: () => assert.fail('not available') })
  const noPipe = createCollaboration({ host: {}, eligible: () => null, collect: () => assert.fail('not available') })
  for (const app of [noHost, noPipe]) {
    assert.equal(app.view('PL000005').available, false)
    assert.throws(() => app.start('PL000005'), { code: 'COLLABORATION_UNAVAILABLE' })
  }
})

s.test('knowledge expiring during a role aborts the next handoff', async () => {
  let time = 10
  let calls = 0
  const eligible = id => ({ ...scope(id), knowledge: [{state:'published',rule:{expiresAt:11}}] })
  const app = createCollaboration({eligible, now:() => time, collect:() => ({}), host:{async run({onAgent}) {
    calls++
    onAgent('isolated_agent_1')
    time = 11
    return 'expired result'
  }}})
  try {
    app.start('PL000005')
    const run = await until(() => app.view('PL000005').run, x => x.state === 'failed')
    assert.equal(calls,1)
    assert.match(run.roles[0].output,/知识已到期/)
    assert(run.roles.slice(1).every(row => row.state === 'skipped'))
  } finally { await app.close() }
})

s.test('a committed knowledge change aborts the active role without waiting for its result', async () => {
  let key = 'v2'
  let activeSignal
  const app = createCollaboration({eligible: () => ({key,owner:'crew'}), collect:() => ({}), host:{async run({signal,onAgent}) {
    onAgent('isolated_agent_1')
    activeSignal = signal
    await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true}))
    return 'must not be retained'
  }}})
  try {
    app.start('PL000005')
    await until(() => activeSignal)
    app.refreshScope()
    assert.equal(activeSignal.aborted,false)
    key = 'withdrawn'
    app.refreshScope()
    assert.equal(activeSignal.reason.code,'COLLABORATION_SCOPE_CHANGED')
    await until(() => app.view('PL000005').available)
    assert.equal(app.view('PL000005').run,null)
  } finally { await app.close() }
})

s.test('durable knowledge revision aborts a role even when reference values return to their original state', async () => {
  const db = new DatabaseSync(':memory:')
  const pipeline = 'PL000005'
  let activeSignal
  let roleCount = 0
  let app
  try {
    const store = createKnowledgeStore(db)
    const refs = createKnowledgeReferences(db)
    const { id } = store.addShared({ title: 'Fixture', source: 'source', effect: 'deny', conditions: [{ key: 'fixture', equals: true, maxAgeMs: 100 }] })
    assert.equal(refs.pin(pipeline, id, 1), true)
    const initial = refs.snapshot(pipeline)
    const eligible = target => ({ key: JSON.stringify(refs.snapshot(target)), owner: 'crew' })
    app = createCollaboration({ eligible, collect: () => ({}), host: { async run({ signal, onAgent }) {
      roleCount++
      onAgent('isolated_agent_1')
      activeSignal = signal
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      return 'late text'
    } } })
    app.start(pipeline)
    await until(() => activeSignal)
    assert.ok(refs.pin('PL000006', id, 1))
    app.refreshScope()
    assert.equal(activeSignal.aborted, false)
    assert.ok(refs.remove(pipeline, id, 1))
    assert.ok(refs.pin(pipeline, id, 1))
    assert.deepEqual(refs.snapshot(pipeline).references, initial.references)
    app.refreshScope()
    assert.equal(activeSignal.reason.code, 'COLLABORATION_SCOPE_CHANGED')
    await until(() => app.view(pipeline).available)
    assert.equal(roleCount, 1)
    assert.equal(app.view(pipeline).run, null)
  } finally { await app?.close(); db.close() }
})

await s.run()
