import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once, EventEmitter } from 'node:events'
import { PassThrough, Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { acceptResearchBootstrap } from '../../lib/team/research-native-bootstrap.js'
import { bindResearchWindowsHostPipe } from '../../lib/team/research-windows-host-pipe.js'
import { relayResearchWindowsSdk } from '../../lib/team/research-windows-sdk-broker.js'
import { encodeResearchWireBoot, encodeResearchWireFrame as encode, readResearchWireFrames as frames,
  researchWireDirection as D, researchWireType as T } from '../../lib/team/research-windows-wire.js'

const context = { schema: 'longbridge-research-input-v1', symbols: ['700.HK'], rules: [], factsAvailable: false, orderAuthority: false }
const config = { endpoint: 'https://no-network.invalid/v1/chat/completions', model: 'offline-only', apiKey: 'fixture-only', timeoutMs: 1200 }
const requests = ['r1\n', 'r2\n', 'r3\n', 'r4\n', 'r5\n']
const write = (stream, data) => new Promise((resolve, reject) => stream.write(data, error => error ? reject(error) : resolve()))
const body = text => Buffer.from(text)
const opts = { timeout: 8000 }

if (process.argv[2] === '--sdk-fixture') {
  const mode = process.argv[3]
  await acceptResearchBootstrap(process, (c, m) => { assert.deepEqual(c, context); assert.deepEqual(m, config) })
  if (mode === 'early') process.exit(0)
  let captured = ''
  for await (const chunk of process.stdin) {
    captured += chunk.toString('utf8')
    await write(process.stdout, chunk)
  }
  assert.equal(captured, requests.join(''))
  if (mode === 'nonzero') process.exitCode = 7
} else {
  function host(mode) {
    const supervisor = new EventEmitter()
    supervisor.stdin = new PassThrough()
    supervisor.stdout = new PassThrough()
    let exited = false
    const close = (code, signal) => {
      if (exited) return false
      exited = true
      supervisor.emit('close', code, signal)
      return true
    }
    supervisor.kill = () => close(null, 'SIGTERM')
    const link = bindResearchWindowsHostPipe({ supervisor, cwd: process.cwd(), context, config })
    const fixture = (async () => {
      const types = []
      const send = (t, b) => write(supervisor.stdout, encode(D.supervisorOutput, t, b))
      for await (const frame of frames(D.hostInput, supervisor.stdin)) {
        types.push(frame.type)
        if (frame.type === T.boot) {
          if (mode === 'abort') return
          await send(T.ready)
        } else if (frame.type === T.request) await send(T.output, frame.body)
      }
      assert.deepEqual(types, [T.boot, ...requests.map(() => T.request), T.finish])
      await send(T.end)
      if (mode !== 'no-clean') await send(T.clean)
      if (mode === 'trailing') await write(supervisor.stdout, Buffer.from([T.clean]))
      supervisor.stdout.end()
      close(mode === 'nonzero' ? 9 : 0, null)
    })()
    return { ...link, fixture }
  }

  test('host forwards SDK bytes but accepts success only after Clean, EOF and exit zero', opts, async () => {
    for (const mode of ['normal', 'no-clean', 'trailing', 'nonzero']) {
      const link = host(mode)
      assert.equal(await link.ready, true)
      const collect = (async () => { let received = ''; for await (const b of link.output) received += b; return received })()
      void collect.catch(() => {})
      for (const r of requests) await write(link.input, r)
      link.input.end()
      await link.fixture
      if (mode === 'normal') {
        assert.equal(await collect, requests.join(''))
        assert.deepEqual(await link.closed, { code: 0, signal: null })
      } else {
        await assert.rejects(collect, { code: 'RESEARCH_WINDOWS_HOST_PIPE' })
        assert.equal((await link.closed).code, null)
      }
    }
  })
  test('host stops before ready without reporting success', opts, async () => {
    const link = host('abort')
    // Ensure it took the Boot but withholds Ready.
    await link.fixture
    link.stop()
    assert.equal(await link.ready, false)
    assert.deepEqual(await link.closed, { code: null, signal: 'SIGTERM' })
  })

  const launch = mode => spawn(process.execPath, [fileURLToPath(import.meta.url), '--sdk-fixture', mode], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
  })
  test('cold Windows SDK may start after 9s; silence at 15s still fails closed', opts, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    for (const ack of [true, false]) {
      const input = new PassThrough(), output = new PassThrough(), child = new EventEmitter()
      const sent = Promise.withResolvers()
      child.stdout = new PassThrough(); child.stdin = new PassThrough(); child.connected = true
      child.kill = () => child.emit('close', null, 'SIGTERM')
      child.disconnect = () => { child.connected = false; child.emit('disconnect') }
      child.send = (_packet, cb) => { cb(); sent.resolve() }
      const relay = relayResearchWindowsSdk(input, output, () => child)
      const denied = assert.rejects(relay, { code: 'RESEARCH_WINDOWS_SDK_BROKER' })
      input.write(encodeResearchWireBoot(context, config))
      await sent.promise
      t.mock.timers.tick(14_999)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(output.read(), null)
      assert.equal(child.connected, true)
      if (ack) {
        child.emit('message', { schema: 'longbridge-research-ready-v1' })
        child.disconnect()
        await new Promise(resolve => setImmediate(resolve))
        assert.deepEqual(output.read(), encode(D.brokerOutput, T.ready))
        input.end(encode(D.hostInput, T.cancel))
      } else t.mock.timers.tick(1)
      await denied
      assert.equal(child.connected, false)
      assert.equal(output.read(), null)
    }
  })
  test('broker rejects malformed Boot without starting SDK', opts, async () => {
    const input = Readable.from([encode(D.hostInput, T.boot, body('{}'))])
    const output = new PassThrough()
    let opened = 0
    await assert.rejects(relayResearchWindowsSdk(input, output, () => { opened++ }), { code: 'RESEARCH_WINDOWS_SDK_BROKER' })
    assert.equal(opened, 0)
    assert.equal(output.read(), null)
  })
  test('broker sends End only after SDK EOF and exit zero, without forwarding Boot or Clean', opts, async () => {
    for (const mode of ['normal', 'nonzero', 'early', 'after-finish']) {
      const input = new PassThrough(), output = new PassThrough()
      let child, exited
      const relay = relayResearchWindowsSdk(input, output, () => {
        child = launch(mode)
        exited = once(child, 'close')
        void exited.catch(() => {})
        return child
      })
      // This entry-point wrapper owns stdout EOF, as does the actual broker process.
      void relay.then(() => output.end(), () => output.end())
      await write(input, encodeResearchWireBoot(context, config))
      let actual = '', ended = false, ready = false
      try {
        for await (const frame of frames(D.brokerOutput, output)) {
          if (frame.type === T.ready) {
            ready = true
            if (mode !== 'early') {
              for (const r of requests) await write(input, encode(D.hostInput, T.request, body(r)))
              await write(input, encode(D.hostInput, T.finish))
              if (mode === 'after-finish') await write(input, encode(D.hostInput, T.request, body('late')))
              input.end()
            }
          } else if (frame.type === T.output) actual += frame.body.toString('utf8')
          else if (frame.type === T.end) ended = true
          else assert.fail('Unexpected broker frame')
        }
        if (mode === 'normal') {
          await relay
          assert(ready && ended)
          assert.equal(actual, requests.join(''))
        } else {
          await assert.rejects(relay, { code: 'RESEARCH_WINDOWS_SDK_BROKER' })
          assert(!ended)
        }
      } finally {
        try { child?.kill() } catch {}
        input.destroy()
        output.destroy()
        await exited?.catch(() => {})
      }
    }
  })
}
