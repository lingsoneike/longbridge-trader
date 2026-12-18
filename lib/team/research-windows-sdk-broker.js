import { timingSafeEqual } from 'node:crypto'
import { sendResearchBootstrap } from './research-native-bootstrap.js'
import { researchIdentityDigest } from './research-runtime-identity.js'
import { createResearchWireGate, decodeResearchWireBoot, encodeResearchWireFrame, readResearchWireFrames,
  researchChallengeBytes, researchProofBytes, researchWireDirection as D, researchWireType as T } from './research-windows-wire.js'

const failure = () => Object.assign(new Error('RESEARCH_WINDOWS_SDK_BROKER'), { code: 'RESEARCH_WINDOWS_SDK_BROKER' })
const write = (stream, bytes) => new Promise((resolve, reject) => {
  stream.write(bytes, error => error ? reject(error) : resolve())
})

// Run once, inside the supervisor's non-breakaway Job. openSdk is a trusted
// fixed launch function: receives no wire arguments and creates a fresh SDK
// child with its own Node IPC. The calling entry must exit nonzero on rejection;
// only the outside supervisor can confirm whole-Job exit and cleanup.
// `measurement` is this broker process's own measured runtime: { identity, assertCurrent }.
export async function relayResearchWindowsSdk(hostInput, hostOutput, openSdk, verifyRequest, measurement) {
  const gate = createResearchWireGate()
  const frames = readResearchWireFrames(D.hostInput, hostInput)
  let child, closed, complete = false, sdkInputEnded = false, rejectIo
  const ioFailure = new Promise((_, reject) => { rejectIo = reject })
  void ioFailure.catch(() => {})
  const fault = () => rejectIo(failure())
  const wait = pending => Promise.race([pending, ioFailure])
  const send = async (type, body = Buffer.alloc(0)) => {
    gate.accept(D.brokerOutput, type, body.length)
    await write(hostOutput, encodeResearchWireFrame(D.brokerOutput, type, body))
  }
  let nonce
  try {
    if (typeof openSdk !== 'function' || hostInput === hostOutput || typeof measurement?.assertCurrent !== 'function' ||
        (verifyRequest !== undefined && typeof verifyRequest !== 'function')) throw failure()
    let expected, desktopBytes, asarBytes
    try {
      expected = researchIdentityDigest(measurement.identity)
      desktopBytes = Buffer.from(measurement.identity.desktopSha256, 'hex')
      asarBytes = Buffer.from(measurement.identity.asarSha256, 'hex')
      if (!Buffer.isBuffer(expected) || expected.length !== 32 || desktopBytes.length !== 32 || asarBytes.length !== 32) throw failure()
      measurement.assertCurrent()
    } catch { throw failure() }
    hostInput.on('error', fault)
    hostOutput.on('error', fault)
    const first = await wait(frames.next())
    if (first.done) throw failure()
    const { type, body } = first.value
    try {
      if (type !== T.challenge || body.length !== researchChallengeBytes) throw failure()
      gate.accept(D.hostInput, type, body.length)
      if (!timingSafeEqual(body.subarray(32, 64), desktopBytes) ||
          !timingSafeEqual(body.subarray(64, 96), asarBytes)) throw failure()
      nonce = Buffer.from(body.subarray(0, 32))
    } finally { body.fill(0) }
    measurement.assertCurrent()
    child = openSdk()
    if (!child?.stdin || !child.stdout) throw failure()
    child.on('error', fault)
    child.stdin.on('error', fault)
    child.stdout.on('error', fault)
    closed = new Promise(resolve => child.once('close', (code, signal) => {
      if (!sdkInputEnded || code !== 0 || signal !== null) fault()
      resolve()
    }))
    const ready = await wait(sendResearchBootstrap(child, {
      nonce,
      identity: measurement.identity,
      publishProof: async proof => {
        if (proof.length !== researchProofBytes || !timingSafeEqual(proof.subarray(32), expected)) throw failure()
        measurement.assertCurrent()
        await wait(send(T.proof, proof))
      },
      boot: async () => {
        const next = await wait(frames.next())
        if (next.done) throw failure()
        const frame = next.value
        let decoded
        try {
          if (frame.type !== T.boot) throw failure()
          gate.accept(D.hostInput, frame.type, frame.body.length)
          decoded = decodeResearchWireBoot(frame.body)
        } finally { frame.body.fill(0) }
        measurement.assertCurrent()
        return { context: decoded.context, config: decoded.config }
      },
    }))
    if (ready !== true) throw failure()
    measurement.assertCurrent()
    await wait(send(T.ready))

    const forwardRequests = async () => {
      let finished = false
      for await (const { type, body } of frames) {
        gate.accept(D.hostInput, type, body.length)
        if (type === T.cancel) throw failure()
        if (type === T.finish) finished = true
        else if (type === T.request) {
          if (verifyRequest !== undefined && verifyRequest(body) !== true) throw failure()
          await write(child.stdin, body)
        }
        else throw failure()
      }
      if (!finished) throw failure()
      sdkInputEnded = true
      await new Promise(resolve => child.stdin.end(resolve))
    }
    const forwardResponses = async () => {
      for await (const bytes of child.stdout) {
        if (!Buffer.isBuffer(bytes)) throw failure()
        for (let i = 0; i < bytes.length; i += 64 * 1024) {
          await send(T.output, bytes.subarray(i, i + 64 * 1024))
        }
      }
      if (!sdkInputEnded) throw failure()
    }
    await wait(Promise.all([forwardRequests(), forwardResponses(), closed]))
    await wait(send(T.end))
    gate.requireComplete()
    complete = true
  } catch { throw failure() }
  finally {
    nonce?.fill(0)
    if (!complete) {
      // Do not wait on a malformed producer or an SDK ignoring shutdown. The
      // entry exits on failure and its Job owner terminates the rest of the tree.
      try { child?.kill() } catch {}
      if (child?.connected) { try { child.disconnect() } catch {} }
      hostInput.destroy()
      void frames.return().catch(() => {})
    }
  }
}
