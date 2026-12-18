import { timingSafeEqual } from 'node:crypto'
import { types } from 'node:util'
import { validateResearchModelConfig, validateResearchModelContext } from './research-model-transport.js'
import { researchIdentityDigest } from './research-runtime-identity.js'

const boot = 'longbridge-research-bootstrap-v1'
const challenge = 'longbridge-research-challenge-v1'
const proof = 'longbridge-research-proof-v1'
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

function identity(value) {
  const [version, adapter, desktopSha256, asarSha256, assetsSha256] =
    exact(value, ['version', 'adapter', 'desktopSha256', 'asarSha256', 'assetsSha256'])
  value = { version, adapter, desktopSha256, asarSha256, assetsSha256 }
  const digest = researchIdentityDigest(value)
  if (!Buffer.isBuffer(digest) || digest.length !== 32) throw failure()
  return { digest, fields: Object.freeze({ version: value.version, adapter: value.adapter,
    desktopSha256: value.desktopSha256, asarSha256: value.asarSha256, assetsSha256: value.assetsSha256 }) }
}

function sameIdentity(fields, expected) {
  return fields.version === expected.version && fields.adapter === expected.adapter &&
    fields.desktopSha256 === expected.desktopSha256 && fields.asarSha256 === expected.asarSha256 &&
    fields.assetsSha256 === expected.assetsSha256
}

function claim(channel, used, timeoutMs) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 15_000 ||
      !channel || !channel.connected || typeof channel.send !== 'function' || typeof channel.disconnect !== 'function' || used.has(channel)) throw failure()
  used.add(channel)
}

// For the owner of a child spawned with a dedicated Node IPC descriptor. The
// challenge is the only value sent before the child proves its runtime identity.
// After verifying that proof, `publishProof(64-byte nonce||fingerprint)` may
// pass it onward before `boot()` supplies `{ context, config }` (callback or
// promise). Only then is the Boot capsule sent. The single timer covers all
// stages and is never reset. Require acknowledgement and closure before prompts.
export async function sendResearchBootstrap(child, { nonce, identity: expectedIdentity, publishProof, boot }, { timeoutMs = 15_000 } = {}) {
  claim(child, usedOutbound, timeoutMs)
  let nonceBytes, expected
  try {
    if (!Buffer.isBuffer(nonce) || nonce.length !== 32) throw failure()
    if (typeof boot !== 'function' || (publishProof !== undefined && typeof publishProof !== 'function')) throw failure()
    nonceBytes = Buffer.from(nonce)
    expected = identity(expectedIdentity)
  } catch { throw failure() }
  const nonceHex = nonceBytes.toString('hex')
  return new Promise((resolve, reject) => {
    let state = 'proof', ack = false, done = false, loading = false
    const cleanup = () => {
      clearTimeout(timer)
      child.off('message', onMessage)
      child.off('disconnect', onDisconnect)
      child.off('error', fail)
    }
    const fail = () => {
      if (done) return
      done = true
      cleanup()
      reject(failure())
    }
    const advance = async proofBytes => {
      try {
        if (publishProof) await publishProof(proofBytes)
        if (done || state !== 'awaitBoot' || !child.connected) throw failure()
        loading = true
        const supplied = await boot()
        loading = false
        if (done || state !== 'awaitBoot' || !child.connected) throw failure()
        const [context, config] = exact(supplied, ['context', 'config'])
        const capsule = packet(context, config)
        state = 'boot'
        try { child.send(capsule, error => { if (error) fail() }) } catch { fail() }
      } catch { fail() }
      finally { proofBytes.fill(0) }
    }
    const onMessage = (message, handle) => {
      try {
        if (handle != null || state === 'done') throw failure()
        if (state === 'proof') {
          const [schema, echoed, claimed] = exact(message, ['schema', 'nonce', 'identity'])
          if (schema !== proof || typeof echoed !== 'string' || echoed.length !== 64 || echoed !== nonceHex) throw failure()
          const actual = identity(claimed)
          if (actual.digest.length !== expected.digest.length || !timingSafeEqual(actual.digest, expected.digest) ||
              !sameIdentity(actual.fields, expected.fields)) throw failure()
          if (loading) throw failure()
          state = 'awaitBoot'
          void advance(Buffer.concat([nonceBytes, actual.digest]))
          return
        }
        if (state === 'boot') {
          if (exact(message, ['schema'])[0] !== ready) throw failure()
          ack = true
          state = 'done'
          return
        }
        throw failure()
      } catch { fail() }
    }
    const onDisconnect = () => {
      if (!ack) { fail(); return }
      state = 'done'
      done = true
      cleanup()
      resolve(true)
    }
    const timer = setTimeout(fail, timeoutMs)
    child.on('message', onMessage)
    child.once('disconnect', onDisconnect)
    child.once('error', fail)
    try { child.send({ schema: challenge, nonce: nonceHex }, error => { if (error) fail() }) }
    catch { fail() }
  })
}

// In the isolated child only. The message listener is installed synchronously
// before `prepare` runs, so an asynchronous runtime measurement cannot lose the
// challenge to Node's pre-listener IPC buffer. `prepare()` returns the measured
// identity (or a promise of it); the SDK proof is sent only after it resolves.
// `setup` must install and verify the restricted adapter synchronously, without
// making a model request. It never receives Agent history, credentials, a
// database path, or trade permission.
export async function acceptResearchBootstrap(channel, prepare, setup, { timeoutMs = 5000 } = {}) {
  claim(channel, usedInbound, timeoutMs)
  if (typeof prepare !== 'function' || typeof setup !== 'function') throw failure()
  return new Promise((resolve, reject) => {
    let state = 'challenge', flushed = false, done = false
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
    const proved = (nonce, claimed) => {
      try {
        if (done || state !== 'preparing' || !channel.connected) throw failure()
        const actual = identity(claimed)
        state = 'proving'
        channel.send({ schema: proof, nonce: nonce.toString('hex'), identity: claimed }, error => {
          if (error || done || state !== 'proving' || !channel.connected) { fail(); return }
          state = 'boot'
        })
      } catch { fail() }
    }
    const onDisconnect = () => {
      if (!flushed) { fail(); return }
      done = true
      cleanup()
      resolve(true)
    }
    const onMessage = (message, handle) => {
      try {
        if (done || handle != null) throw failure()
        if (state === 'challenge') {
          const [schema, nonceHex] = exact(message, ['schema', 'nonce'])
          if (schema !== challenge || typeof nonceHex !== 'string' || !/^[0-9a-f]{64}$/u.test(nonceHex)) throw failure()
          const nonce = Buffer.from(nonceHex, 'hex')
          state = 'preparing'
          let pending
          try { pending = prepare() } catch { throw failure() }
          Promise.resolve(pending).then(claimed => proved(nonce, claimed), () => fail())
          return
        }
        if (state === 'boot') {
          const [schema, context, config] = exact(message, ['schema', 'context', 'config'])
          if (schema !== boot) throw failure()
          const capsule = packet(context, config)
          const result = setup(capsule.context, capsule.config)
          if (types.isPromise(result)) void result.catch(() => {})
          if (result !== undefined) throw failure()
          if (done || !channel.connected || state !== 'boot') throw failure()
          state = 'ready'
          channel.send({ schema: ready }, error => {
            if (error || done || !channel.connected || state !== 'ready') { fail(); return }
            flushed = true
            state = 'done'
            try { channel.disconnect() } catch { fail() }
          })
          return
        }
        throw failure()
      } catch { fail() }
    }
    const timer = setTimeout(fail, timeoutMs)
    channel.on('message', onMessage)
    channel.once('disconnect', onDisconnect)
    channel.once('error', fail)
  })
}
