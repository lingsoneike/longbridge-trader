import { isAbsolute } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { createResearchWireGate, encodeResearchWireBoot, encodeResearchWireFrame, readResearchWireFrames,
  researchWireDirection as D, researchWireType as T } from './research-windows-wire.js'

const failure = () => Object.assign(new Error('RESEARCH_WINDOWS_HOST_PIPE'), { code: 'RESEARCH_WINDOWS_HOST_PIPE' })
const write = (stream, bytes) => new Promise((resolve, reject) => {
  stream.write(bytes, error => error ? reject(error) : resolve())
})

// Bind an already spawned, trusted outside-Job supervisor to a Native Worker.
// The fixed supervisor binary, private cwd, credential provenance and failed-run
// cleanup belong to the launcher, not the stream adapter. Stopping never reports
// a clean exit: dropping the last Job handle is the kernel's kill backstop.
export function bindResearchWindowsHostPipe({ supervisor, cwd, context, config }) {
  if (!supervisor?.stdin || !supervisor.stdout || !isAbsolute(cwd ?? '')) {
    try { supervisor?.kill() } catch {}
    throw failure()
  }
  const { stdin, stdout } = supervisor
  const gate = createResearchWireGate({ allowSupervisorClean: true })
  const output = new PassThrough()
  let settleReady, rejectFailure, failed = false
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
    try { supervisor.kill() } catch {}
    stdin.destroy()
    stdout.destroy()
  }
  supervisor.on('error', fail)
  stdin.on('error', fail)
  stdout.on('error', fail)
  output.on('error', fail)
  const send = (type, body) => {
    gate.accept(D.hostInput, type, body?.length ?? 0)
    return write(stdin, encodeResearchWireFrame(D.hostInput, type, body))
  }
  const input = new Writable({
    write(chunk, _encoding, done) {
      Promise.resolve().then(() => send(T.request, chunk)).then(() => done(), () => done(failure()))
    },
    final(done) {
      Promise.resolve().then(() => send(T.finish)).then(() => stdin.end(done), () => done(failure()))
    },
  })
  input.on('error', fail)
  const received = (async () => {
    let boot
    try {
      boot = encodeResearchWireBoot(context, config)
      gate.accept(D.hostInput, T.boot, boot.length - 5)
      await wait(write(stdin, boot))
      boot.fill(0)
      for await (const { type, body } of readResearchWireFrames(D.supervisorOutput, stdout)) {
        gate.accept(D.supervisorOutput, type, body.length)
        if (type === T.ready) settleReady(true)
        else if (type === T.output) await wait(write(output, body))
      }
      gate.requireComplete()
      const exit = await wait(processExit)
      if (failed || exit.code !== 0 || exit.signal !== null) throw failure()
      output.end()
      return true
    } catch { fail(); return false }
    finally { boot?.fill(0) }
  })()
  const closed = Promise.all([processExit, received]).then(([exit, ok]) => ok ? exit : { code: null, signal: exit.signal })
  return Object.freeze({ cwd, input, output, ready, closed, stop() {
    // No wait on an unresponsive control pipe. Closing the outside supervisor
    // loses the receipt, even if the kernel promptly kills all descendants.
    fail()
  } })
}
