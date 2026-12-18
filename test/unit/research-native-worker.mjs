import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import { createNativeResearchWorker } from '../../lib/team/research-native-worker.js'
import { researchNativeRoles, researchNativeRoute } from '../../lib/team/research-native-adapter.js'

const context = { schema: 'longbridge-research-input-v1', symbols: ['700.HK'], rules: [], factsAvailable: false, orderAuthority: false }
const draft = '{"symbol":"700.HK","thesis":"No corroboration.","confidence":0.2}'
const denied = { code: 'RESEARCH_NATIVE_PROTOCOL' }
const ok = { code: 0, signal: null }
const cwd = resolve('isolated-fixture')
const messageId = 'receipt-1'
function mock({ intercept, teardown, timeoutMs = 2000, onRequest, ready = Promise.resolve(true) } = {}) {
  const calls = []
  let release, stopped = 0, launches = 0
  const closed = new Promise(resolve => { release = resolve })
  const worker = createNativeResearchWorker({ timeoutMs, launch(projection) {
    launches++
    assert.notEqual(projection, context)
    assert.deepEqual(projection, context)
    assert(Object.isFrozen(projection.symbols))
    const output = new PassThrough()
    function send(request, frames) {
      for (const frame of (intercept ? intercept(request, frames) : frames)) {
        const bytes = Buffer.isBuffer(frame) ? frame : Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
        // Split frames at arbitrary UTF-8 byte boundaries.
        output.write(bytes.subarray(0, 9))
        output.write(bytes.subarray(9))
      }
    }
    const input = new Writable({
      write(bytes, _, callback) {
        const req = JSON.parse(bytes)
        const p = req.params
        calls.push(req)
        onRequest?.(req)
        let frames
        const reply = result => ({ id: req.id, result })
        if (req.method === 'initialize') {
          assert.deepEqual(p, { cwd, ...researchNativeRoute })
          frames = [reply({ serverInfo: { name: 'deepseek-harness-sdk-runtime', version: '0.0.1' } })]
        } else if (req.method === 'session/prompt') {
          const spec = Object.values(researchNativeRoles).find(role => role.sessionId === p.sessionId)
          assert.deepEqual(p, { sessionId: spec.sessionId, contentBlocks: [{ type: 'text', text: spec.prompt }] })
          frames = [reply({ messageId })]
        } else {
          assert.equal(req.method, 'session/wait')
          const spec = Object.values(researchNativeRoles).find(role => role.sessionId === p.sessionId)
          const text = spec === researchNativeRoles.reader ? 'no-trade' : draft
          const notice = (method, data) => ({ method, params: { sessionId: spec.sessionId, ...data } })
          const event = (seq, type, data) => notice('session.event', { event: { seq, type, surfaceOp: 'append', data } })
          const status = status => notice('session.status', { status })
          const content = text => [{ type: 'text', text }]
          frames = [status('running'), event(1, 'turn/start', { turn: 1 }),
            event(2, 'user/message', { id: messageId, role: 'user', source: { kind: 'user' }, content: content(spec.prompt) }),
            event(3, 'assistant/message', { turn: 1, step: 1,
              message: { id: 'assistant-1', role: 'assistant', source: { kind: 'model', ...researchNativeRoute }, content: content(text) },
              stream: [{ chunk: { type: 'block-start', index: 0, blockType: 'text' } },
                { type: 'text-chunks', index: 0, texts: [text] }, { chunk: { type: 'block-end', index: 0, block: content(text)[0] } },
                { chunk: { type: 'finish', reason: { kind: 'stop' } } }],
            }), event(4, 'turn/end', { turn: 1, reason: { kind: 'completed' } }), status('idle'), reply({})]
        }
        send(req, frames)
        callback()
      },
      final(callback) {
        if (teardown) teardown(output, release)
        else { output.end(); release(ok) }
        callback()
      },
    })
    return { cwd, input, output, ready, closed, stop() {
      stopped++
      output.destroy()
      input.destroy()
      release({ code: 1, signal: null })
    } }
  } })
  return { run: ({ signal = new AbortController().signal, ensureCurrent = () => {}, onDecision } = {}) => worker.runResearch({ signal, ensureCurrent, context }, onDecision),
    calls, get stopped() { return stopped }, get launches() { return launches } }
}

let acknowledge
const handoff = mock({ ready: new Promise(resolve => { acknowledge = resolve }) })
const afterBoot = handoff.run()
await tick()
assert.equal(handoff.calls.length, 0)
acknowledge(true)
assert.equal(await afterBoot, draft)
for (const ready of [Promise.resolve(false), Promise.reject(new Error('private detail')), new Promise(() => {})]) {
  const deniedBoot = mock({ ready, timeoutMs: 100 })
  await assert.rejects(deniedBoot.run(), denied)
  assert.equal(deniedBoot.calls.length, 0)
  assert.equal(deniedBoot.stopped, 1)
}
console.log('ok never writes SDK stdin until a verified private boot')

for (const result of [
  {serverInfo:{name:'deepseek-harness-sdk-runtime'}},
  {serverInfo:{name:'deepseek-harness-sdk-runtime',version:'0.0.2'}},
  {serverInfo:{name:'deepseek-harness-sdk-runtime',version:'0.0.1',extra:true}},
  {serverInfo:{name:'deepseek-harness-sdk-runtime',version:'0.0.1'},tools:[]},
]) {
  const fixture = mock({ intercept: (req, frames) => req.method === 'initialize' ? [{id:req.id,result}] : frames })
  await assert.rejects(fixture.run(),denied)
  assert.deepEqual(fixture.calls.map(r => r.method),['initialize'])
  assert.equal(fixture.stopped,1)
}
console.log('ok unknown SDK handshake stops before either role')

let exit, returned = false
const success = mock({ teardown(output, release) { output.end(); exit = release } })
const decisions = []
const pending = success.run({ onDecision: vote => decisions.push(vote) }).then(result => { returned = true; return result })
await tick()
assert.equal(returned, false)
assert.deepEqual(decisions, [])
assert.equal(success.calls.length, 5)
exit(ok)
assert.equal(await pending, draft)
assert.deepEqual(decisions, ['no-trade'])
const failedExit = mock({ teardown(output, release) { output.end(); release({ code: 1, signal: null }) } })
await assert.rejects(failedExit.run({ onDecision: vote => decisions.push(vote) }), denied)
assert.deepEqual(decisions, ['no-trade'])
assert.equal(success.stopped, 0)
console.log('ok waits for SDK close after EOF before releasing the verified draft')

for (const mutation of [
  frames => [{ ...frames[0], params: { ...frames[0].params, sessionId: 'other-session' } }, ...frames.slice(1)],
  frames => frames.filter(frame => frame.params?.status !== 'idle'),
  frames => [frames[0], { ...frames[1], params: { ...frames[1].params, event: { seq: 0, type: 'tool/call' } } }, ...frames.slice(1)],
  frames => [...frames.slice(0, -1), { ...frames.at(-1), id: 100 }],
  () => [Buffer.from([0xff, 10])],
  () => [Buffer.alloc(65537, 32)],
]) {
  const fixture = mock({ intercept: (req, frames) => req.method === 'session/wait' ? mutation(frames) : frames })
  await assert.rejects(fixture.run(), denied)
  assert.equal(fixture.calls.length, 3, 'reader fault must not dispatch reviewer')
  assert.equal(fixture.stopped, 1)
}
console.log('ok rejects wrong session, missing idle, tool event, response skew, and invalid wire')

for (const role of ['reader','reviewer']) {
  for (const fault of ['role','event','overflow']) {
    const fixture = mock({ intercept(req, frames) {
      if (req.method !== 'session/wait' || req.params.sessionId !== researchNativeRoles[role].sessionId) return frames
      const user = frames[2].params.event
      if (fault === 'role') user.data.content[0].text = researchNativeRoles[role === 'reader' ? 'reviewer' : 'reader'].prompt
      if (fault === 'event') user.type = 'unknown/receipt'
      if (fault === 'overflow') {
        const more = Array.from({length:61}, (_,i) => ({method:'session.event',params:{sessionId:req.params.sessionId,
          event:{seq:i+5,type:'session/title',data:{}}}}))
        frames.splice(5,0,...more)
      }
      return frames
    } })
    const votes = []
    await assert.rejects(fixture.run({onDecision: value => votes.push(value)}),denied)
    assert.equal(fixture.calls.length,role === 'reader' ? 3 : 5)
    assert.deepEqual(votes,[])
    assert.equal(fixture.stopped,1)
  }
}
console.log('ok neither role accepts a swapped prompt, unknown event or 65th event')

for (const teardown of [
  (output, close) => { output.end(); close({ code: 1, signal: null }) },
  (output, close) => { output.end('{"jsonrpc":"2.0"}\n'); close(ok) },
  (output, close) => { output.end('{"jsonrpc":"2.0"}'); close(ok) },
  output => output.end(), // clean EOF but no verified exit
]) {
  const fixture = mock({ teardown, timeoutMs: 300 })
  await assert.rejects(fixture.run(), denied)
  assert.equal(fixture.calls.length, 5)
  assert.equal(fixture.stopped, 1)
}
console.log('ok rejects nonzero exit, late frame, partial EOF, and unconfirmed exit')

const revoked = new AbortController()
const withdrawal = Object.assign(new Error('revoked'), { code: 'RESEARCH_STOPPED' })
const fixture = mock({ onRequest(req) { if (req.method === 'session/wait') revoked.abort(withdrawal) } })
await assert.rejects(fixture.run({ signal: revoked.signal }), error => error === withdrawal)
assert.equal(fixture.calls.length, 3)
assert.equal(fixture.stopped, 1)
await assert.rejects(fixture.run({ signal: revoked.signal }), error => error === withdrawal)
assert.equal(fixture.launches, 1)
console.log('ok revocation kills the worker before reviewer and pre-abort does not launch')
