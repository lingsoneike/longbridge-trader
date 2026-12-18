import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once, EventEmitter } from 'node:events'
import { PassThrough, Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { acceptResearchBootstrap } from '../../lib/team/research-native-bootstrap.js'
import { bindResearchWindowsHostPipe } from '../../lib/team/research-windows-host-pipe.js'
import { researchIdentityDigest } from '../../lib/team/research-runtime-identity.js'
import { relayResearchWindowsSdk } from '../../lib/team/research-windows-sdk-broker.js'
import { setupResearchNativeSdk, verifyResearchSdkChild } from '../../lib/team/research-native-sdk-setup.js'
import { encodeResearchWireBoot, encodeResearchWireFrame as encode, readResearchWireFrames as frames,
  researchWireDirection as D, researchWireType as T } from '../../lib/team/research-windows-wire.js'

const context = { schema: 'longbridge-research-input-v1', symbols: ['700.HK'], rules: [], factsAvailable: false, orderAuthority: false }
const config = { endpoint: 'https://no-network.invalid/v1/chat/completions', model: 'offline-only', apiKey: 'fixture-only', timeoutMs: 1200 }
const requests = ['r1\n', 'r2\n', 'r3\n', 'r4\n', 'r5\n']
const write = (stream, data) => new Promise((resolve, reject) => stream.write(data, error => error ? reject(error) : resolve()))
const body = text => Buffer.from(text)
const opts = { timeout: 8000 }
const identity = Object.freeze({ version: 'fixture-version', adapter: 'fixture-adapter',
  desktopSha256: 'aa'.repeat(32), asarSha256: 'bb'.repeat(32), assetsSha256: 'cc'.repeat(32) })
const fingerprint = researchIdentityDigest(identity)
const desktopBytes = Buffer.from(identity.desktopSha256, 'hex')
const asarBytes = Buffer.from(identity.asarSha256, 'hex')
const measurement = Object.freeze({ identity, assertCurrent() {} })

class CopyingPassThrough extends PassThrough {
  // An OS pipe copies bytes before the write callback resolves.
  _transform(chunk, encoding, callback) { callback(null, Buffer.from(chunk)) }
}

if (process.argv[2] === '--sdk-fixture') {
  const mode = process.argv[3]
  await acceptResearchBootstrap(process, async () => identity, (c, m) => { assert.deepEqual(c, context); assert.deepEqual(m, config) })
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
    supervisor.stdin = new CopyingPassThrough()
    supervisor.stdout = new PassThrough()
    let exited = false, checks = 0
    const close = (code, signal) => {
      if (exited) return false
      exited = true
      supervisor.emit('close', code, signal)
      return true
    }
    supervisor.kill = () => close(null, 'SIGTERM')
    const staleMode = mode === 'stale-request' || mode === 'stale-finish'
    const link = bindResearchWindowsHostPipe({ supervisor, cwd: process.cwd(), context, config, identity,
      ensureCurrent: () => {
        checks++
        if (staleMode && checks > 4) throw Object.assign(new Error('stale'), { code: 'RESEARCH_RUNTIME_IDENTITY' })
      } })
    const fixture = (async () => {
      const types = []
      const send = (t, b) => write(supervisor.stdout, encode(D.supervisorOutput, t, b))
      try {
        for await (const frame of frames(D.hostInput, supervisor.stdin)) {
          types.push(frame.type)
          if (frame.type === T.challenge) {
            assert.equal(frame.body.length, 96)
            const nonce = frame.body.subarray(0, 32)
            assert.deepEqual(frame.body.subarray(32, 64), desktopBytes)
            assert.deepEqual(frame.body.subarray(64, 96), asarBytes)
            if (mode === 'bad-proof' || mode === 'wrong-nonce') {
              const wrong = Buffer.concat([nonce, fingerprint])
              wrong[mode === 'bad-proof' ? 63 : 0] ^= 1
              await send(T.proof, wrong)
              continue
            }
            await send(T.proof, Buffer.concat([nonce, fingerprint]))
          } else if (frame.type === T.boot) {
            if (mode === 'bad-proof' || mode === 'wrong-nonce') {
              supervisor.stdout.end()
              close(null, 'SIGTERM')
              return types
            }
            if (mode === 'abort') return
            await send(T.ready)
          } else if (frame.type === T.request) await send(T.output, frame.body)
        }
      } catch (error) {
        if (!['bad-proof', 'wrong-nonce', 'stale-request', 'stale-finish'].includes(mode)) throw error
      }
      if (mode === 'bad-proof' || mode === 'wrong-nonce') return types
      if (staleMode) return types
      assert.deepEqual(types, [T.challenge, T.boot, ...requests.map(() => T.request), T.finish])
      await send(T.end)
      if (mode !== 'no-clean') await send(T.clean)
      if (mode === 'trailing') await write(supervisor.stdout, Buffer.from([T.clean]))
      supervisor.stdout.end()
      close(mode === 'nonzero' ? 9 : 0, null)
    })()
    return { ...link, fixture, checks: () => checks }
  }

  test('host proves identity before Boot and accepts success only after Clean, EOF and exit zero', opts, async () => {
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
        assert.equal(link.checks(), 9)
      } else {
        await assert.rejects(collect, { code: 'RESEARCH_WINDOWS_HOST_PIPE' })
        assert.equal((await link.closed).code, null)
      }
    }
  })
  test('host rejects a proof for another identity or nonce and never releases Boot', opts, async () => {
    for (const mode of ['bad-proof', 'wrong-nonce']) {
      const link = host(mode)
      assert.deepEqual(await link.fixture, [T.challenge], mode)
      assert.equal(await link.ready, false)
      assert.deepEqual(await link.closed, { code: null, signal: 'SIGTERM' })
      assert.equal(link.checks(), 2)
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
  test('host refuses stale runtime identity before writing any frame', () => {
    const supervisor = new EventEmitter()
    supervisor.stdin = new PassThrough()
    supervisor.stdout = new PassThrough()
    let killed = 0
    supervisor.kill = () => { killed++ }
    assert.throws(() => bindResearchWindowsHostPipe({ supervisor, cwd: process.cwd(), context, config, identity,
      ensureCurrent: () => { throw Error('stale') } }), { code: 'RESEARCH_WINDOWS_HOST_PIPE' })
    assert.equal(killed, 1)
    assert.equal(supervisor.stdin.read(), null)
  })
  test('SDK child verifies exact patch path, argv0 and required environment', () => {
    const root = process.cwd()
    const runtime = {
      cwd: () => root,
      execPath: `${root}\\DeepSeek Harness.exe`,
      execArgv: [],
      env: { ELECTRON_RUN_AS_NODE: '1', SystemRoot: 'C:\\Windows' },
    }
    const cli = `${root}\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js`
    const patch = fileURLToPath(new URL('../../lib/team/research-native-sdk.patch.yml', import.meta.url))
    const argv = [runtime.execPath, cli, '--profile', 'sdk-minimal', '--patch', patch]
    const options = {
      runtime,
      assertRuntime: () => root,
      resolveCli: value => { assert.equal(value, cli); return { cliBin: cli, llmEntry: 'file:///fixture-llm.js' } },
    }
    assert.equal(verifyResearchSdkChild(argv, options), 'file:///fixture-llm.js')
    const cases = [
      ['foreign yml', ({ argv: v }) => { v[5] = `${root}\\foreign.yml` }],
      ['wrong argv0', ({ argv: v }) => { v[0] = `${root}\\node.exe` }],
      ['missing electron env', ({ runtime: r }) => { delete r.env.ELECTRON_RUN_AS_NODE }],
      ['wrong electron env', ({ runtime: r }) => { r.env.ELECTRON_RUN_AS_NODE = '0' }],
      ['missing SystemRoot', ({ runtime: r }) => { delete r.env.SystemRoot }],
      ['relative SystemRoot', ({ runtime: r }) => { r.env.SystemRoot = 'Windows' }],
      ['wrong profile', ({ argv: v }) => { v[3] = 'default' }],
      ['extra argument', ({ argv: v }) => { v.push('extra') }],
      ['nonempty execArgv', ({ runtime: r }) => { r.execArgv = ['--inspect'] }],
      ['wrong cwd', ({ runtime: r }) => { r.cwd = () => `${root}\\foreign` }],
      ['non-function cwd', ({ runtime: r }) => { r.cwd = root }],
    ]
    for (const [label, mutate] of cases) {
      const candidateArgv = [...argv]
      const candidateRuntime = { ...runtime, env: { ...runtime.env } }
      mutate({ argv: candidateArgv, runtime: candidateRuntime })
      assert.throws(() => verifyResearchSdkChild(candidateArgv, { ...options, runtime: candidateRuntime }),
        { code: 'RESEARCH_NATIVE_SDK_SETUP' }, label)
    }
    assert.throws(() => verifyResearchSdkChild(argv, { ...options,
      resolveCli: () => ({ cliBin: `${root}\\foreign-bin.js`, llmEntry: 'file:///fixture-llm.js' }) }),
    { code: 'RESEARCH_NATIVE_SDK_SETUP' })
    assert.throws(() => verifyResearchSdkChild(argv, { ...options, assertRuntime: () => { throw Error('no') } }),
      { code: 'RESEARCH_NATIVE_SDK_SETUP' })
  })
  test('SDK refuses to prove when required adapter capabilities are missing', opts, async () => {
    const cases = [
      ['on', ctx => { ctx.on = null }],
      ['effect', ctx => { ctx.effect = null }],
      ['tools.getAll', ctx => { ctx.tools.getAll = null }],
      ['tools.guard', ctx => { ctx.tools.guard = null }],
      ['llm.listProviders', ctx => { ctx.llm.listProviders = null }],
      ['llm.registerAdapter', ctx => { ctx.llm.registerAdapter = null }],
      ['tools', ctx => { ctx.tools = null }],
      ['llm', ctx => { ctx.llm = null }],
    ]
    for (const [label, remove] of cases) {
      const ctx = { on() {}, effect() {}, tools: { getAll: () => [], guard() {} },
        llm: { listProviders: () => [], registerAdapter: () => () => {} } }
      remove(ctx)
      const sent = []
      const channel = new EventEmitter()
      Object.assign(channel, {
        connected: true,
        send(message, callback) { sent.push(message); callback?.() },
        disconnect() {
          if (!this.connected) return
          this.connected = false
          this.emit('disconnect')
        },
      })
      const pending = setupResearchNativeSdk(ctx, { channel })
      void pending.catch(() => {})
      channel.emit('message', { schema: 'longbridge-research-challenge-v1', nonce: 'ab'.repeat(32) })
      await assert.rejects(pending, { code: 'RESEARCH_NATIVE_SDK_SETUP' }, label)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(sent.some(message => message?.schema === 'longbridge-research-proof-v1'), false, label)
      assert.equal(sent.some(message => message?.schema === 'longbridge-research-refused-v1'), true, label)
      assert.equal(channel.connected, false, label)
    }
  })
  test('host rechecks runtime identity before each queued request and finish and writes nothing once stale', opts, async () => {
    for (const mode of ['stale-request', 'stale-finish']) {
      const link = host(mode)
      assert.equal(await link.ready, true)
      const received = []
      let firstOutput
      const gotOutput = new Promise(resolve => { firstOutput = resolve })
      const outputClosed = new Promise(resolve => {
        link.output.on('data', chunk => { received.push(chunk); firstOutput() })
        link.output.on('error', error => resolve(error))
        link.output.on('end', () => resolve(null))
      })
      await write(link.input, requests[0])
      await gotOutput
      let queued
      if (mode === 'stale-request') queued = write(link.input, requests[1]).catch(error => error)
      else link.input.end()
      assert.deepEqual(await link.closed, { code: null, signal: 'SIGTERM' })
      if (queued) assert.equal((await queued).code, 'RESEARCH_WINDOWS_HOST_PIPE')
      const types = await link.fixture
      assert.deepEqual(types, [T.challenge, T.boot, T.request])
      assert.equal(link.checks(), 5)
      assert.equal((await outputClosed).code, 'RESEARCH_WINDOWS_HOST_PIPE')
      assert.equal(Buffer.concat(received).toString('utf8'), requests[0])
    }
  })

  const launch = mode => spawn(process.execPath, [fileURLToPath(import.meta.url), '--sdk-fixture', mode], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'ignore', 'ipc'],
  })
  test('cold Windows SDK may start after 9s; silence at 15s still fails closed', opts, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    for (const ack of [true, false]) {
      const input = new PassThrough(), output = new PassThrough(), child = new EventEmitter()
      const gotBoot = Promise.withResolvers()
      const nonce = Buffer.alloc(32, ack ? 0x41 : 0x42)
      const proofBytes = Buffer.concat([nonce, fingerprint])
      child.stdout = new PassThrough(); child.stdin = new PassThrough(); child.connected = true
      child.kill = () => child.emit('close', null, 'SIGTERM')
      child.disconnect = () => { child.connected = false; child.emit('disconnect') }
      child.send = (packet, cb) => {
        const message = JSON.parse(JSON.stringify(packet))
        if (message.schema === 'longbridge-research-challenge-v1') {
          assert.equal(message.nonce, nonce.toString('hex'))
          cb()
          queueMicrotask(() => child.emit('message', { schema: 'longbridge-research-proof-v1', nonce: message.nonce, identity }))
        } else if (message.schema === 'longbridge-research-bootstrap-v1') {
          assert.deepEqual(message.context, context)
          cb()
          gotBoot.resolve()
        } else throw Error('unexpected SDK frame')
      }
      const relay = relayResearchWindowsSdk(input, output, () => child, undefined, measurement)
      const denied = assert.rejects(relay, { code: 'RESEARCH_WINDOWS_SDK_BROKER' })
      input.write(Buffer.concat([
        encode(D.hostInput, T.challenge, Buffer.concat([nonce, desktopBytes, asarBytes])),
        encodeResearchWireBoot(context, config),
      ]))
      await gotBoot.promise
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(output.read(), encode(D.brokerOutput, T.proof, proofBytes))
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
  test('broker rejects malformed Boot or a foreign Challenge without starting SDK', opts, async () => {
    for (const bytes of [
      encode(D.hostInput, T.boot, body('{}')),
      encode(D.hostInput, T.challenge, Buffer.concat([Buffer.alloc(32, 9), Buffer.alloc(32, 1), Buffer.alloc(32, 2)])),
    ]) {
      const input = Readable.from([bytes])
      const output = new PassThrough()
      let opened = 0
      await assert.rejects(relayResearchWindowsSdk(input, output, () => { opened++ }, undefined, measurement),
        { code: 'RESEARCH_WINDOWS_SDK_BROKER' })
      assert.equal(opened, 0)
      assert.equal(output.read(), null)
    }
  })
  test('broker publishes Proof before Boot and sends End only after SDK EOF and exit zero', opts, async () => {
    for (const [index, mode] of ['normal', 'nonzero', 'early', 'after-finish', 'cancel'].entries()) {
      const input = new PassThrough(), output = new PassThrough()
      let child, exited
      const nonce = Buffer.alloc(32, 0x61 + index)
      const expectedProof = Buffer.concat([nonce, fingerprint])
      const relay = relayResearchWindowsSdk(input, output, () => {
        child = launch(mode)
        exited = once(child, 'close')
        void exited.catch(() => {})
        return child
      }, undefined, measurement)
      // This entry-point wrapper owns stdout EOF, as does the actual broker process.
      void relay.then(() => output.end(), () => output.end())
      await write(input, encode(D.hostInput, T.challenge, Buffer.concat([nonce, desktopBytes, asarBytes])))
      let actual = '', ended = false, ready = false, proved = false
      try {
        for await (const frame of frames(D.brokerOutput, output)) {
          if (frame.type === T.proof) {
            assert.equal(proved, false)
            proved = true
            assert.deepEqual(frame.body, expectedProof)
            await write(input, encodeResearchWireBoot(context, config))
          } else if (frame.type === T.ready) {
            assert.equal(proved, true)
            ready = true
            if (mode === 'cancel') {
              await write(input, encode(D.hostInput, T.cancel))
              input.end()
            } else if (mode !== 'early') {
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
          assert(ready && ended && proved)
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
