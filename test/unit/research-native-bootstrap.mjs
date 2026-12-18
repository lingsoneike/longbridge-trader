import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { test } from 'node:test'
import { acceptResearchBootstrap, sendResearchBootstrap } from '../../lib/team/research-native-bootstrap.js'
import { researchIdentityDigest } from '../../lib/team/research-runtime-identity.js'

const context = { schema: 'longbridge-research-input-v1', symbols: ['700.HK'], rules: [], factsAvailable: false, orderAuthority: false }
const config = { endpoint: 'https://fixture.invalid/chat/completions', model: 'fixture-model', apiKey: 'non-secret-test-marker', timeoutMs: 2000 }
const denied = { code: 'RESEARCH_NATIVE_BOOTSTRAP', message: 'RESEARCH_NATIVE_BOOTSTRAP' }
const identity = Object.freeze({ version: 'fixture-version', adapter: 'fixture-adapter',
  desktopSha256: '11'.repeat(32), asarSha256: '22'.repeat(32), assetsSha256: '33'.repeat(32) })
const boot = { schema: 'longbridge-research-bootstrap-v1', context, config }
const ack = { schema: 'longbridge-research-ready-v1' }
const challenge = nonce => ({ schema: 'longbridge-research-challenge-v1', nonce: nonce.toString('hex') })
const proof = nonce => ({ schema: 'longbridge-research-proof-v1', nonce: nonce.toString('hex'), identity })
const nonce = Buffer.alloc(32, 7)
function args(overrides = {}) {
  return { nonce: Buffer.from(nonce), identity, boot: async () => ({ context, config }), ...overrides }
}
function channelPair() {
  const left = new EventEmitter(), right = new EventEmitter()
  for (const [ch, peer] of [[left, right], [right, left]]) {
    ch.connected = true
    ch.disconnect = () => {
      ch.connected = peer.connected = false
      queueMicrotask(() => { ch.emit('disconnect'); peer.emit('disconnect') })
    }
    ch.send = (value, callback) => {
      const data = JSON.parse(JSON.stringify(value))
      queueMicrotask(() => { peer.emit('message', data); callback() })
    }
  }
  return [left, right]
}
function answerProof(peer, onBoot) {
  let first = true
  peer.on('message', message => {
    if (first) {
      first = false
      assert.deepEqual(message, challenge(nonce))
      peer.send(proof(nonce), () => {})
      return
    }
    onBoot(peer, message)
  })
}

test('one exact handoff proves identity, publishes proof, freezes inputs, flushes acknowledgement and closes IPC', async () => {
  const [parent, child] = channelPair()
  const events = []
  let published, installed = 0
  const ready = acceptResearchBootstrap(child, async () => {
    events.push('prepare')
    return identity
  }, (received, model) => {
    assert.deepEqual(received, context)
    assert.deepEqual(model, config)
    assert(Object.isFrozen(received.symbols) && Object.isFrozen(model))
    events.push('setup')
    installed++
  })
  const sent = sendResearchBootstrap(parent, args({
    publishProof: async bytes => { published = Buffer.from(bytes); events.push('proof') },
    boot: async () => { events.push('boot'); return { context, config } },
  }))
  assert.deepEqual(await Promise.all([sent, ready]), [true, true])
  assert.equal(installed, 1)
  assert.deepEqual(events, ['prepare', 'proof', 'boot', 'setup'])
  assert.deepEqual(published, Buffer.concat([nonce, researchIdentityDigest(identity)]))
  assert.equal(parent.connected, false)
  await assert.rejects(sendResearchBootstrap(parent, args()), denied)
  await assert.rejects(acceptResearchBootstrap(child, async () => identity, () => {}), denied)
})

test('parent refuses extra fields, duplicate or premature disconnect, and missing closure', async () => {
  for (const reply of [
    (peer) => { peer.send({ ...ack, unexpected: true }, () => peer.disconnect()) },
    (peer) => { peer.send(ack, () => {}); peer.send(ack, () => peer.disconnect()) },
    (peer) => peer.disconnect(),
    (peer) => peer.send(ack, () => {}),
  ]) {
    const [parent, peer] = channelPair()
    answerProof(peer, reply)
    await assert.rejects(sendResearchBootstrap(parent, args(), { timeoutMs: 50 }), denied)
  }
})

test('invalid config is rejected before any Boot capsule is sent', async () => {
  const [parent, peer] = channelPair()
  let messages = 0
  peer.on('message', message => {
    messages++
    if (messages === 1) {
      assert.deepEqual(message, challenge(nonce))
      peer.send(proof(nonce), () => {})
    } else {
      assert.fail('unvalidated credentials must not be sent')
    }
  })
  await assert.rejects(sendResearchBootstrap(parent, args({
    boot: async () => ({ context, config: { ...config, brokerToken: 'unexpected' } }),
  })), denied)
  assert.equal(messages, 1)
})

test('a duplicate Boot capsule invalidates even a ready frame already queued by the child', async () => {
  const [parent, child] = channelPair()
  const send = parent.send
  parent.send = (value, callback) => {
    send(value, callback)
    if (value?.schema === 'longbridge-research-bootstrap-v1') send(value, () => {})
  }
  const inbound = acceptResearchBootstrap(child, async () => identity, () => {})
  const outbound = sendResearchBootstrap(parent, args())
  await Promise.all([assert.rejects(inbound, denied), assert.rejects(outbound, denied)])
})

test('proof is withheld while async identity measurement is pending and the one timer covers it', async () => {
  const [parent, child] = channelPair()
  const received = []
  parent.on('message', message => received.push(message))
  const ready = acceptResearchBootstrap(child, () => new Promise(resolve => setTimeout(() => resolve(identity), 15)), () => {})
  child.emit('message', challenge(nonce))
  assert.equal(received.length, 0)
  const [message] = await once(parent, 'message')
  assert.deepEqual(message, proof(nonce))
  parent.send(boot, () => {})
  assert.equal(await ready, true)
  assert.deepEqual(received, [proof(nonce), ack])

  const [, stalled] = channelPair()
  const timed = acceptResearchBootstrap(stalled, () => new Promise(() => {}), () => {}, { timeoutMs: 20 })
  stalled.emit('message', challenge(nonce))
  await assert.rejects(timed, denied)
  assert.equal(stalled.connected, false)
})

test('child refuses out-of-order frames, duplicate challenges, bad identity and malformed Boot', async () => {
  const [, early] = channelPair()
  const outOfOrder = acceptResearchBootstrap(early, async () => identity, () => {})
  early.emit('message', boot)
  await assert.rejects(outOfOrder, denied)
  assert.equal(early.connected, false)

  const [, duplicate] = channelPair()
  let calls = 0
  const doubled = acceptResearchBootstrap(duplicate, () => { calls++; return new Promise(() => {}) }, () => {})
  duplicate.emit('message', challenge(nonce))
  duplicate.emit('message', challenge(nonce))
  await assert.rejects(doubled, denied)
  assert.equal(calls, 1)

  for (const claimed of [{ ...identity, unexpected: true }, { ...identity, assetsSha256: 'bad' }, null]) {
    const [parent, child] = channelPair()
    const seen = []
    parent.on('message', message => seen.push(message.schema))
    const pending = acceptResearchBootstrap(child, async () => claimed, () => {})
    child.emit('message', challenge(nonce))
    await assert.rejects(pending, denied)
    if (parent.connected) await once(parent, 'disconnect')
    assert.equal(seen.includes('longbridge-research-proof-v1'), false)
  }
})

test('refusal never disconnects inside buffered message delivery, even when send throws or stalls', async () => {
  for (const scenario of ['throw', 'sync', 'stalled']) {
    const [, child] = channelPair()
    const disconnect = child.disconnect
    let inside = true, reentrant = false
    child.disconnect = () => { reentrant ||= inside; disconnect() }
    child.send = (message, callback) => {
      assert.deepEqual(message, { schema: 'longbridge-research-refused-v1' })
      if (scenario === 'throw') throw Error('closed')
      if (scenario === 'sync') callback()
    }
    const closed = new Promise(resolve => child.once('disconnect', resolve))
    const inbound = acceptResearchBootstrap(child, async () => identity, () => assert.fail('invalid input'))
    child.emit('message', {})
    inside = false
    await assert.rejects(inbound, denied)
    await closed
    assert.equal(reentrant, false)
  }
})

test('child refuses duplicate capsule, transferred handle, malformed config and setup failures', async () => {
  const deliverBoot = async (deliver, setup) => {
    const [parent, child] = channelPair()
    const pending = acceptResearchBootstrap(child, async () => identity, setup)
    const echoed = once(parent, 'message')
    child.emit('message', challenge(nonce))
    assert.deepEqual((await echoed)[0], proof(nonce))
    deliver(child)
    await assert.rejects(pending, denied)
    if (child.connected) await once(child, 'disconnect')
    assert.equal(child.connected, false)
  }
  for (const [deliver, setup] of [
    [child => { child.emit('message', boot); child.emit('message', boot) }, () => {}],
    [child => child.emit('message', boot, {}), () => assert.fail('unexpected handle')],
    [child => child.emit('message', { ...boot, config: { ...config, brokerToken: 'unexpected' } }), () => assert.fail('unexpected config')],
    [child => child.emit('message', boot), () => { throw new Error('private detail') }],
    [child => child.emit('message', boot), async () => { throw new Error('private detail') }],
  ]) {
    await deliverBoot(deliver, setup)
  }
})
