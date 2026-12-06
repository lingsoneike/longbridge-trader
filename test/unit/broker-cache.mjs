import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createCachedFetcher } from '../../lib/broker-cache.js'

const s = suite('broker-cache')

function harness({ ttlMs = 1000, mode = 'live', load, errorMessage, staleNote, fallback } = {}) {
  let clock = 10_000
  let calls = 0
  const fetchCached = createCachedFetcher({
    ttlMs,
    now: () => clock,
    modeOf: () => mode,
    load: async (...args) => { calls += 1; return load(...args) },
    errorMessage,
    staleNote,
    fallback,
  })
  return {
    fetchCached,
    tick: (ms) => { clock += ms },
    calls: () => calls,
    setMode: (m) => { mode = m },
  }
}

s.test('a fresh cache hit does not call the broker', async () => {
  const h = harness({ load: async () => ({ rows: [1] }) })
  assert.deepEqual(await h.fetchCached(), { rows: [1] })
  assert.deepEqual(await h.fetchCached(), { rows: [1] })
  assert.equal(h.calls(), 1)
})

s.test('ttl expiry and mode change both force a reload', async () => {
  const h = harness({ load: async (tag) => ({ rows: [tag] }) })
  await h.fetchCached('a')
  h.tick(1000)
  await h.fetchCached('b')
  assert.equal(h.calls(), 2)
  h.setMode('broker-paper')
  await h.fetchCached('c')
  assert.equal(h.calls(), 3)
})

s.test('a failure with a same-mode cache shows stale data with a note', async () => {
  let fail = false
  const h = harness({
    load: async () => { if (fail) throw new Error('boom'); return { rows: [7] } },
    staleNote: (ms) => `（显示 ${Math.round(ms / 1000)} 秒前的数据）`,
  })
  await h.fetchCached()
  fail = true
  h.tick(5000)
  const out = await h.fetchCached()
  assert.deepEqual(out.rows, [7])
  assert.match(out.note, /boom（显示 5 秒前的数据）/)
})

s.test('a failure without cache uses the fallback shape', async () => {
  const h = harness({
    load: async () => { throw new Error('down') },
    fallback: (note, at) => ({ rows: [], note, at }),
  })
  const out = await h.fetchCached()
  assert.deepEqual(out.rows, [])
  assert.equal(out.note, 'down')
  assert.equal(out.at, 10_000)
})

s.test('after a mode change a failure does not serve the other mode cache', async () => {
  let fail = false
  const h = harness({
    load: async () => { if (fail) throw new Error('down'); return { rows: ['live'] } },
    fallback: (note) => ({ rows: [], note }),
  })
  await h.fetchCached()
  fail = true
  h.setMode('broker-paper')
  const out = await h.fetchCached()
  assert.deepEqual(out.rows, [])
  assert.equal(out.note, 'down')
})

s.test('invalidate forces the next read to hit the broker again', async () => {
  const h = harness({ load: async () => ({ rows: [1] }) })
  const block = h.fetchCached
  await block()
  block.invalidate()
  await block()
  assert.equal(h.calls(), 2)
})

s.test('account identity also isolates a stale fallback', async () => {
  const accountA = {}, accountB = {}
  const fetch = createCachedFetcher({ ttlMs: 100, accountOf: account => account,
    load: async account => { if (account === accountB) throw new Error('B unavailable'); return { rows: ['A'] } } })
  await fetch(accountA)
  assert.deepEqual(Object.keys(await fetch(accountB)).sort(), ['at', 'note'])
})

s.test('invalidation stops a delayed request from repopulating the cache', async () => {
  let release
  let calls = 0
  const fetch = createCachedFetcher({ ttlMs: 100, now: () => 0,
    load: () => ++calls === 1 ? new Promise(resolve => { release = resolve }) : { rows: ['fresh'] } })
  const pending = fetch()
  fetch.invalidate()
  release({ rows: ['old'] })
  assert.deepEqual(await pending, { rows: ['old'] })
  assert.deepEqual(await fetch(), { rows: ['fresh'] })
  assert.equal(calls, 2)
})

await s.run()
