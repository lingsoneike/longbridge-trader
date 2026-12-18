import { randomBytes, timingSafeEqual } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { createResearchWireGate, encodeResearchWireBoot, encodeResearchWireFrame, readResearchWireFrames,
  researchWireDirection as D, researchWireType as T } from './research-windows-wire.js'
import { researchIdentityDigest } from './research-runtime-identity.js'

const failure = () => Object.assign(new Error('RESEARCH_WINDOWS_HOST_PIPE'), { code: 'RESEARCH_WINDOWS_HOST_PIPE' })
const write = (stream, bytes) => new Promise((resolve, reject) => {
  stream.write(bytes, error => error ? reject(error) : resolve())
})

// Bind an already spawned, trusted outside-Job supervisor to a Native Worker.
// The fixed supervisor binary, private cwd, credential provenance and failed-run
// cleanup belong to the launcher, not the stream adapter. Stopping never reports
// a clean exit: dropping the last Job handle is the kernel's kill backstop.
// The Host generates the only nonce and releases Boot only after the supervisor
// returns a Proof for that nonce and this exact runtime identity.
export function bindResearchWindowsHostPipe({ supervisor, cwd, context, config, identity, ensureCurrent }) {
  if (!supervisor?.stdin || !supervisor.stdout || !isAbsolute(cwd ?? '') || typeof ensureCurrent !== 'function') {
    try { supervisor?.kill() } catch {}
    throw failure()
  }
  let expected, boot, desktopBytes, asarBytes
  try {
    ensureCurrent()
    expected = researchIdentityDigest(identity)
    if (!Buffer.isBuffer(expected) || expected.length !== 32) throw failure()
    desktopBytes = Buffer.from(identity.desktopSha256, 'hex')
    asarBytes = Buffer.from(identity.asarSha256, 'hex')
    if (desktopBytes.length !== 32 || asarBytes.length !== 32) throw failure()
    boot = encodeResearchWireBoot(context, config)
  } catch {
    try { supervisor.kill() } catch {}
    throw failure()
  }
  const { stdin, stdout } = supervisor
  const gate = createResearchWireGate({ allowSupervisorClean: true })
  const output = new PassThrough()
  let settleReady, rejectFailure, failed = false, input
  const ready = new Promise(resolve => { settleReady = resolve })
  const stopped = new Promise((_, reject) => { rejectFailure = reject })
  void stopped.catch(() => {})
  const wait = pending => Promise.race([pending, stopped])
  const processExit = new Promise(resolve => {
    supervisor.once('close', (code, signal) => resolve({ code, signal }))
  })
  const fail = () => {
    if (failed) return
    failed = true
    rejectFailure(failure())
    settleReady(false)
    output.destroy(failure())
    try { input?.destroy(failure()) } catch {}
    try { supervisor.kill() } catch {}
    stdin.destroy()
    stdout.destroy()
  }
  supervisor.on('error', fail)
  stdin.on('error', fail)
  stdout.on('error', fail)
  output.on('error', fail)
  const send = (type, body) => {
    if (failed) throw failure()
    gate.accept(D.hostInput, type, body?.length ?? 0)
    return write(stdin, encodeResearchWireFrame(D.hostInput, type, body))
  }
  input = new Writable({
    write(chunk, _encoding, done) {
      Promise.resolve().then(() => { ensureCurrent(); return send(T.request, chunk) })
        .then(() => done(), () => { fail(); done(failure()) })
    },
    final(done) {
      Promise.resolve().then(() => { ensureCurrent(); return send(T.finish) })
        .then(() => stdin.end(done), () => { fail(); done(failure()) })
    },
  })
  input.on('error', fail)
  const received = (async () => {
    const nonce = randomBytes(32)
    try {
      const challenge = Buffer.concat([nonce, desktopBytes, asarBytes])
      if (challenge.length !== 96) throw failure()
      gate.accept(D.hostInput, T.challenge, challenge.length)
      ensureCurrent()
      await wait(write(stdin, encodeResearchWireFrame(D.hostInput, T.challenge, challenge)))
      let proved = false
      for await (const { type, body } of readResearchWireFrames(D.supervisorOutput, stdout)) {
        gate.accept(D.supervisorOutput, type, body.length)
        if (!proved) {
          if (type !== T.proof || body.length !== 64) throw failure()
          if (!timingSafeEqual(body.subarray(0, 32), nonce) ||
              !timingSafeEqual(body.subarray(32, 64), expected)) throw failure()
          proved = true
          ensureCurrent()
          gate.accept(D.hostInput, T.boot, boot.length - 5)
          const outbound = Buffer.from(boot)
          try {
            await wait(write(stdin, outbound))
          } finally {
            outbound.fill(0)
            boot.fill(0)
            boot = null
          }
          continue
        }
        if (type === T.ready) settleReady(true)
        else if (type === T.output) await wait(write(output, body))
      }
      if (!proved) throw failure()
      gate.requireComplete()
      const exit = await wait(processExit)
      if (failed || exit.code !== 0 || exit.signal !== null) throw failure()
      output.end()
      return true
    } catch { fail(); return false }
    finally { nonce.fill(0); boot?.fill(0) }
  })()
  const closed = Promise.all([processExit, received]).then(([exit, ok]) => ok ? exit : { code: null, signal: exit.signal })
  return Object.freeze({ cwd, input, output, ready, closed, stop() {
    // No wait on an unresponsive control pipe. Closing the outside supervisor
    // loses the receipt, even if the kernel promptly kills all descendants.
    fail()
  } })
}
