import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { acceptResearchBootstrap, sendResearchBootstrap } from '../../lib/team/research-native-bootstrap.js'

const context = { schema: 'longbridge-research-input-v1', symbols: ['700.HK'], rules: [], factsAvailable: false, orderAuthority: false }
const config = { endpoint: 'https://fixture.invalid/chat/completions', model: 'fixture-model', apiKey: 'non-secret-test-marker', timeoutMs: 2000 }
const denied = { code: 'RESEARCH_NATIVE_BOOTSTRAP', message: 'RESEARCH_NATIVE_BOOTSTRAP' }
const boot = { schema: 'longbridge-research-bootstrap-v1', context, config }
const ack = { schema: 'longbridge-research-ready-v1' }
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

test('one exact handoff freezes inputs, flushes acknowledgement and closes IPC', async () => {
  const [parent, child] = channelPair()
  let installed = 0
  const ready = acceptResearchBootstrap(child, (received, model) => {
    assert.deepEqual(received, context)
    assert.deepEqual(model, config)
    assert(Object.isFrozen(received.symbols) && Object.isFrozen(model))
    installed++
  })
  assert.deepEqual(await Promise.all([sendResearchBootstrap(parent, context, config), ready]), [true, true])
  assert.equal(installed, 1)
  assert.equal(parent.connected, false)
  await assert.rejects(sendResearchBootstrap(parent, context, config), denied)
  await assert.rejects(acceptResearchBootstrap(child, () => {}), denied)
})

test('parent refuses extra fields, duplicate or premature disconnect, and missing closure', async () => {
  for (const reply of [
    peer => { peer.send({ ...ack, unexpected: true }, () => peer.disconnect()) },
    peer => { peer.send(ack, () => {}); peer.send(ack, () => peer.disconnect()) },
    peer => peer.disconnect(),
    peer => peer.send(ack, () => {}),
  ]) {
    const [parent, peer] = channelPair()
    peer.once('message', () => reply(peer))
    await assert.rejects(sendResearchBootstrap(parent, context, config, { timeoutMs: 50 }), denied)
  }
  const [parent, peer] = channelPair()
  peer.once('message', () => assert.fail('unvalidated credentials must not be sent'))
  await assert.rejects(sendResearchBootstrap(parent, context, { ...config, brokerToken: 'unexpected' }), denied)
})

test('a duplicate capsule invalidates even a ready frame already queued by the child', async () => {
  const [parent, child] = channelPair()
  const send = parent.send
  parent.send = (value, callback) => { send(value, callback); send(value, () => {}) }
  const inbound = acceptResearchBootstrap(child, () => {})
  const outbound = sendResearchBootstrap(parent, context, config)
  await Promise.all([assert.rejects(inbound, denied), assert.rejects(outbound, denied)])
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
    const inbound = acceptResearchBootstrap(child, () => assert.fail('invalid input'))
    child.emit('message', {})
    inside = false
    await assert.rejects(inbound, denied)
    await closed
    assert.equal(reentrant, false)
  }
})

test('child refuses duplicate capsule, transferred handle, malformed config and setup failures', async () => {
  for (const [deliver, setup] of [
    [child => { child.emit('message', boot); child.emit('message', boot) }, () => {}],
    [child => child.emit('message', boot, {}), () => assert.fail('unexpected handle')],
    [child => child.emit('message', { ...boot, config: { ...config, brokerToken: 'unexpected' } }), () => assert.fail('unexpected config')],
    [child => child.emit('message', boot), () => { throw new Error('private detail') }],
    [child => child.emit('message', boot), async () => { throw new Error('private detail') }],
  ]) {
    const [, child] = channelPair()
    const pending = acceptResearchBootstrap(child, setup)
    deliver(child)
    await assert.rejects(pending, denied)
    assert.equal(child.connected, false)
  }
})
