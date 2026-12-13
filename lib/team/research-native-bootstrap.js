import { types } from 'node:util'
import { validateResearchModelConfig, validateResearchModelContext } from './research-model-transport.js'

const boot = 'longbridge-research-bootstrap-v1'
const ready = 'longbridge-research-ready-v1'
const usedOutbound = new WeakSet()
const usedInbound = new WeakSet()
const failure = () => Object.assign(new Error('RESEARCH_NATIVE_BOOTSTRAP'), { code: 'RESEARCH_NATIVE_BOOTSTRAP' })

function exact(value, keys) {
  if (!value || typeof value !== 'object' || types.isProxy(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).length !== keys.length) throw failure()
  return keys.map(key => {
    const d = Object.getOwnPropertyDescriptor(value, key)
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) throw failure()
    return d.value
  })
}

function packet(context, config) {
  return Object.freeze({ schema: boot, context: validateResearchModelContext(context), config: validateResearchModelConfig(config) })
}

function claim(channel, used, timeoutMs) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15_000 ||
      !channel || !channel.connected || typeof channel.send !== 'function' || typeof channel.disconnect !== 'function' || used.has(channel)) throw failure()
  used.add(channel)
}

// For the owner of a child spawned with a dedicated Node IPC descriptor. The
// capsule is not exported through argv, env, files, stdio or Cordis Config.
// Require the exact acknowledgement and channel closure before any SDK prompt.
// The parent clock includes loading Electron and the installed SDK from cold.
// The child has only 5s once loaded; Job and grant deadlines are independent.
export async function sendResearchBootstrap(child, context, config, { timeoutMs = 15_000 } = {}) {
  claim(child, usedOutbound, timeoutMs)
  let capsule
  try { capsule = packet(context, config) } catch { throw failure() }
  return new Promise((resolve, reject) => {
    let ack = false
    const cleanup = () => {
      clearTimeout(timer)
      child.off('message', onMessage)
      child.off('disconnect', onDisconnect)
      child.off('error', fail)
    }
    const fail = () => { cleanup(); reject(failure()) }
    const onMessage = (message, handle) => {
      try {
        if (handle != null || ack || exact(message, ['schema'])[0] !== ready) throw failure()
        ack = true
      } catch { fail() }
    }
    const onDisconnect = () => { if (ack) { cleanup(); resolve(true) } else fail() }
    const timer = setTimeout(fail, timeoutMs)
    child.on('message', onMessage)
    child.once('disconnect', onDisconnect)
    child.once('error', fail)
    try { child.send(capsule, error => { if (error) fail() }) } catch { fail() }
  })
}

// In the isolated child only. `setup` must install and verify the restricted
// adapter synchronously, without making a model request. It never receives any
// Agent history, broker credential, database path, or trade permission.
export async function acceptResearchBootstrap(channel, setup, { timeoutMs = 5000 } = {}) {
  claim(channel, usedInbound, timeoutMs)
  if (typeof setup !== 'function') throw failure()
  return new Promise((resolve, reject) => {
    let received = false, flushed = false, done = false
    const cleanup = () => {
      clearTimeout(timer)
      channel.off('message', onMessage)
      channel.off('disconnect', onDisconnect)
      channel.off('error', fail)
    }
    const fail = () => {
      if (done) return
      done = true
      cleanup()
      // If ready was queued but has not finished flushing, a second frame
      // invalidates it on the parent. Never echo the capsule or the exception.
      if (channel.connected) {
        // Node may be replaying buffered messages while installing the first
        // listener. Synchronous disconnect there clears the pending-message
        // queue under its owner. Flush the refusal first, with a bounded close
        // if the parent stops reading. Neither path can issue a new ready.
        const close = () => {
          clearTimeout(deadline)
          if (channel.connected) { try { channel.disconnect() } catch {} }
        }
        const deadline = setTimeout(close, 250)
        try { channel.send({ schema: 'longbridge-research-refused-v1' }, () => queueMicrotask(close)) }
        catch { queueMicrotask(close) }
      }
      reject(failure())
    }
    const onDisconnect = () => {
      if (!flushed) { fail(); return }
      done = true
      cleanup()
      resolve(true)
    }
    const onMessage = (message, handle) => {
      try {
        if (received || handle != null) throw failure()
        received = true
        const [schema, context, config] = exact(message, ['schema', 'context', 'config'])
        if (schema !== boot) throw failure()
        const capsule = packet(context, config)
        const result = setup(capsule.context, capsule.config)
        if (types.isPromise(result)) void result.catch(() => {})
        if (result !== undefined) throw failure()
        if (done || !channel.connected) throw failure()
        channel.send({ schema: ready }, error => {
          if (error || done || !channel.connected) { fail(); return }
          flushed = true
          try { channel.disconnect() } catch { fail() }
        })
      } catch { fail() }
    }
    const timer = setTimeout(fail, timeoutMs)
    channel.on('message', onMessage)
    channel.once('disconnect', onDisconnect)
    channel.once('error', fail)
  })
}
