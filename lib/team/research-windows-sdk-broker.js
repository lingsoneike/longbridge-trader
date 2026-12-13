import { sendResearchBootstrap } from './research-native-bootstrap.js'
import { createResearchWireGate, decodeResearchWireBoot, encodeResearchWireFrame, readResearchWireFrames,
  researchWireDirection as D, researchWireType as T } from './research-windows-wire.js'

const failure = () => Object.assign(new Error('RESEARCH_WINDOWS_SDK_BROKER'), { code: 'RESEARCH_WINDOWS_SDK_BROKER' })
const write = (stream, bytes) => new Promise((resolve, reject) => {
  stream.write(bytes, error => error ? reject(error) : resolve())
})

// Run once, inside the supervisor's non-breakaway Job. openSdk is a trusted
// fixed launch function: receives no wire arguments and creates a fresh SDK
// child with its own Node IPC. The calling entry must exit nonzero on rejection;
// only the outside supervisor can confirm whole-Job exit and cleanup.
export async function relayResearchWindowsSdk(hostInput, hostOutput, openSdk, verifyRequest) {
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
  try {
    if (typeof openSdk !== 'function' || hostInput === hostOutput) throw failure()
    hostInput.on('error', fault)
    hostOutput.on('error', fault)
    const first = await wait(frames.next())
    if (first.done) throw failure()
    const { type, body } = first.value
    let boot
    try {
      if (type !== T.boot) throw failure()
      gate.accept(D.hostInput, type, body.length)
      boot = decodeResearchWireBoot(body)
    } finally { body.fill(0) }
    child = openSdk()
    if (!child?.stdin || !child.stdout) throw failure()
    child.on('error', fault)
    child.stdin.on('error', fault)
    child.stdout.on('error', fault)
    closed = new Promise(resolve => child.once('close', (code, signal) => {
      if (!sdkInputEnded || code !== 0 || signal !== null) fault()
      resolve()
    }))
    const ready = await wait(sendResearchBootstrap(child, boot.context, boot.config))
    boot = undefined
    if (ready !== true) throw failure()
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
