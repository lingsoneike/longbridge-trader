import { isAbsolute } from 'node:path'
import { researchNativeRoles, researchNativeRoute } from './research-native-adapter.js'
import { proveResearchNativeTurn } from './research-native-proof.js'
import { validateResearchModelContext } from './research-model-transport.js'

const maxFrame = 64 * 1024
const maxOutput = 256 * 1024
const fail = () => Object.assign(new Error('RESEARCH_NATIVE_PROTOCOL'), { code: 'RESEARCH_NATIVE_PROTOCOL' })
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key))

async function* frames(output) {
  const pending = Buffer.alloc(maxFrame)
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let length = 0, total = 0, count = 0
  for await (const chunk of output) {
    if (!Buffer.isBuffer(chunk) || (total += chunk.length) > maxOutput) throw fail()
    for (let start = 0; start < chunk.length;) {
      const end = chunk.indexOf(10, start)
      const next = end < 0 ? chunk.length : end
      const size = next - start
      if (length + size > maxFrame) throw fail()
      chunk.copy(pending, length, start, next)
      length += size
      if (end < 0) break
      if (++count > 192) throw fail()
      const frame = JSON.parse(decoder.decode(pending.subarray(0, length)))
      if (frame?.jsonrpc !== '2.0') throw fail()
      length = 0
      yield frame
      start = next + 1
    }
  }
  if (length) throw fail()
}

// Protocol half of the Host-private Worker. `launch` is trusted, synchronous,
// and receives only the validated projection. It must create a fresh restricted
// SDK process and return { cwd, input, output, ready, closed, stop }. `ready`
// must prove private boot before any request. `closed` reports { code, signal }
// after process exit and cleanup; stop must terminate its whole process tree.
// This module is not itself the boot/ACL/isolation authority.
export function createNativeResearchWorker({ launch, timeoutMs = 55_000 }) {
  if (typeof launch !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw fail()
  return Object.freeze({ async runResearch({ signal, ensureCurrent, context }, onDecision) {
    if (!(signal instanceof AbortSignal) || typeof ensureCurrent !== 'function') throw fail()
    const checkpoint = () => { signal.throwIfAborted(); ensureCurrent(); signal.throwIfAborted() }
    checkpoint()
    const projection = validateResearchModelContext(context)
    checkpoint()
    let child, timer, closed, clean = false, interrupted = false, wake, cleaned
    const cancellation = new Promise(resolve => { wake = resolve })
    const interrupt = () => {
      if (interrupted) return
      interrupted = true
      try { child?.stop() } catch { /* Never project launcher errors. */ }
      wake()
    }
    try {
      signal.addEventListener('abort', interrupt, { once: true })
      timer = setTimeout(interrupt, timeoutMs)
      child = launch(projection)
      closed = Promise.resolve(child?.closed).catch(() => null)
      const ready = Promise.resolve(child?.ready).catch(() => false)
      if (typeof child?.cwd !== 'string' || !isAbsolute(child.cwd) || typeof child.stop !== 'function' ||
          typeof child.closed?.then !== 'function' || typeof child.ready?.then !== 'function') throw fail()
      const { input, output } = child
      input.on('error', interrupt)
      output.on('error', interrupt)
      if (interrupted) {
        try { child.stop() } catch { /* Never project launcher errors. */ }
        throw fail()
      }
      const lines = frames(output)[Symbol.asyncIterator]()
      const check = () => { checkpoint(); if (interrupted) throw fail() }
      const wait = async promise => {
        const value = await Promise.race([promise, cancellation])
        check()
        return value
      }
      let id = 0
      async function rpc(method, params, active) {
        check()
        const expected = ++id
        await wait(new Promise((resolve, reject) => input.write(JSON.stringify({ jsonrpc: '2.0', id: expected, method, params }) + '\n',
          error => error ? reject(error) : resolve())))
        while (true) {
          const { value, done } = await wait(lines.next())
          if (done) throw fail()
          if (exact(value, ['jsonrpc', 'id', 'result'])) {
            if (value.id !== expected) throw fail()
            return value.result
          }
          if (!active || !exact(value, ['jsonrpc', 'method', 'params']) || value.params?.sessionId !== active.sessionId) throw fail()
          if (value.method === 'session.event') {
            if (!exact(value.params, ['sessionId', 'event']) || active.events.length >= 64 || active.status === 'idle') throw fail()
            active.events.push(value.params.event)
          } else if (value.method === 'session.status') {
            const next = active.status === null ? 'running' : active.status === 'running' ? 'idle' : null
            if (!next || !exact(value.params, ['sessionId', 'status']) || value.params.status !== next ||
                (next === 'idle' && active.events.at(-1)?.type !== 'turn/end')) throw fail()
            active.status = next
          } else throw fail()
        }
      }
      async function role(name) {
        const { sessionId, prompt } = researchNativeRoles[name]
        const active = { sessionId, events: [], status: null }
        const sent = await rpc('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text: prompt }] }, active)
        if (!exact(sent, ['messageId']) || typeof sent.messageId !== 'string' || !sent.messageId) throw fail()
        const settled = await rpc('session/wait', { sessionId }, active)
        if (!exact(settled, []) || active.status !== 'idle') throw fail()
        return proveResearchNativeTurn(active.events, name, sent.messageId, projection.symbols)
      }
      if (await wait(ready) !== true) throw fail()
      const hello = await rpc('initialize', { cwd: child.cwd, ...researchNativeRoute })
      // This is the SDK wire revision, not the Desktop package version.
      if (!exact(hello, ['serverInfo']) || !exact(hello.serverInfo, ['name', 'version']) ||
          hello.serverInfo.name !== 'deepseek-harness-sdk-runtime' || hello.serverInfo.version !== '0.0.1') throw fail()
      const decision = await role('reader')
      const text = await role('reviewer')
      check()
      input.end()
      if (!(await wait(lines.next())).done) throw fail()
      const exit = await wait(closed)
      if (exit?.code !== 0 || exit.signal !== null) throw fail()
      clean = true
      check()
      // Both native turns, EOF and cleanup were verified. No change to the SDK wire DTO.
      onDecision?.(decision)
      return text
    } catch {
      // Recheck the caller's grant/deadline; otherwise expose only the stable code.
      checkpoint()
      throw fail()
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', interrupt)
      if (child && !clean) {
        interrupt()
        // No output can escape if termination cannot be confirmed. A trusted
        // launcher must also own cleanup when a process fails to stop in time.
        try { await Promise.race([closed, new Promise(resolve => { cleaned = setTimeout(resolve, 3000) })]) }
        finally { clearTimeout(cleaned) }
      }
    }
  } })
}
