import { spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const launcher = fileURLToPath(new URL('./restricted-sdk-host.mjs', import.meta.url))
const reader = 'isolated-role-reader'
const reviewer = 'isolated-role-reviewer-run32'
const maxFrame = 64 * 1024
const maxBytes = 256 * 1024
const maxDraft = 4096

const protocol = () => Object.assign(new Error('Isolated fixture worker did not complete the expected SDK protocol.'),
  { code: 'RESEARCH_WORKER_PROTOCOL' })

export async function* decodeFixtureFrames(stdout) {
  let pending = Buffer.alloc(0)
  let bytes = 0
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for await (const chunk of stdout) {
    bytes += chunk.length
    if (bytes > maxBytes) throw protocol()
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const part = chunk.subarray(start, end < 0 ? chunk.length : end)
      if (pending.length + part.length > maxFrame) throw protocol()
      pending = Buffer.concat([pending, part])
      if (end < 0) break
      let frame
      try { frame = JSON.parse(decoder.decode(pending)) } catch { throw protocol() }
      if (!frame || typeof frame !== 'object' || Array.isArray(frame) || frame.jsonrpc !== '2.0') throw protocol()
      pending = Buffer.alloc(0)
      yield frame
      start = end + 1
    }
  }
  if (pending.length) throw protocol()
}

// The fixture adapter uses a fixed local deterministic model and fixed prompts.
// This is not a production service, a configured provider, or an OS sandbox.
export function createNativeResearchWorkerFixture(install) {
  if (!isAbsolute(install ?? '')) throw new TypeError('Trusted installed SDK path is required.')
  const sdk = realpathSync(install)
  return Object.freeze({ async runResearch({ signal, ensureCurrent, context }) {
    const checkpoint = () => { signal.throwIfAborted(); ensureCurrent() }
    checkpoint()
    const root = mkdtempSync(join(tmpdir(), 'fixture-research-worker-'))
    let child, closed, watchdog
    let goodExit = false
    let interrupted = false
    const abort = () => {
      interrupted = true
      child?.stdin.end()
      child?.stdout.destroy()
    }
    try {
      const env = { ELECTRON_RUN_AS_NODE: '1' }
      for (const key of ['SystemRoot', 'USERPROFILE', 'HOME', 'DSH_HOME', 'DSH_PROFILE_DIR']) {
        if (process.env[key]) env[key] = process.env[key] // home exclusions used only by the launcher
      }
      child = spawn(process.execPath, [launcher, '--home', join(root, 'dsh-team-probe-timed-research-stdio'), '--install', sdk], {
        cwd: root, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
      })
      closed = new Promise(resolve => {
        child.once('close', (code, reason) => resolve(code === 0 && reason === null))
        child.once('error', abort)
      })
      child.stdin.on('error', abort)
      signal.addEventListener('abort', abort, { once: true })
      watchdog = setTimeout(abort, 12_000)
      const lines = decodeFixtureFrames(child.stdout)[Symbol.asyncIterator]()
      let id = 0
      let output = null
      const check = () => { checkpoint(); if (interrupted) throw protocol() }
      function observe(frame) {
        const params = frame.params
        const stream = params?.event?.data?.stream
        if (stream === undefined) return
        if (!Array.isArray(stream) || !output || params.sessionId !== output.sessionId) throw protocol()
        for (const item of stream) {
          const chunk = item?.chunk
          if (chunk?.type === 'block-start' && chunk.index === 0 && chunk.blockType === 'text' && output.step === 0) {
            output.step = 1
          } else if (!chunk && item?.type === 'text-chunks' && item.index === 0 && output.step === 1 &&
              Array.isArray(item.texts) && item.texts.length > 0 && item.texts.every(text => typeof text === 'string')) {
            output.delta += item.texts.join('')
            if (Buffer.byteLength(output.delta) > maxDraft) throw protocol()
          } else if (chunk?.type === 'block-end' && chunk.index === 0 && chunk.block?.type === 'text' &&
              typeof chunk.block.text === 'string' && chunk.block.text === output.delta && output.step === 1) {
            output.step = 2
          } else if (chunk?.type === 'finish' && chunk.reason?.kind === 'stop' && output.step === 2) {
            output.step = 3
          } else throw protocol()
        }
      }
      async function call(method, params) {
        check()
        const expected = ++id
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: expected, method, params }) + '\n')
        while (true) {
          const { done, value } = await lines.next()
          check()
          if (done) throw protocol()
          if (Object.hasOwn(value, 'id')) {
            if (value.id !== expected || Object.hasOwn(value, 'error') || !Object.hasOwn(value, 'result')) throw protocol()
            return value.result
          }
          observe(value)
        }
      }
      async function round(sessionId, text) {
        output = { sessionId, step: 0, delta: '' }
        const started = await call('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text }] })
        if (typeof started?.messageId !== 'string' || !started.messageId) throw protocol()
        const waited = await call('session/wait', { sessionId })
        if (!waited || Array.isArray(waited) || typeof waited !== 'object' || Object.keys(waited).length || output.step !== 3) throw protocol()
        const { delta } = output
        output = null
        return delta
      }
      const ready = await call('initialize', { provider: 'isolated-fixture', model: 'fixture' })
      if (ready?.serverInfo?.name !== 'deepseek-harness-sdk-runtime') throw protocol()
      const prompt = (role, handoff = null) => {
        if (!context) return ['offline-' + role, 'published-v2', handoff].filter(Boolean).join(':')
        const text = 'scoped-research:' + JSON.stringify({ role, context, handoff })
        if (Buffer.byteLength(text) > 12800) throw protocol()
        return text
      }
      const first = await round(reader, prompt('reader'))
      if (first !== 'reader-deny') throw protocol()
      const last = await round(reviewer, prompt('reviewer', first))
      child.stdin.end()
      for await (const frame of lines) {
        check()
        if (Object.hasOwn(frame, 'id')) throw protocol()
        observe(frame)
      }
      if (!await closed) throw protocol()
      goodExit = true
      check()
      return last
    } finally {
      clearTimeout(watchdog)
      signal.removeEventListener('abort', abort)
      if (closed && !goodExit) {
        abort()
        // The launcher owns the SDK child and stops it on control EOF.
        const force = setTimeout(() => child.kill(), 4_000)
        try { await closed } finally { clearTimeout(force) }
      }
      rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 })
    }
  } })
}
