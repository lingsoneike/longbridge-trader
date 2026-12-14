import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { readScopedNativeFixtureInput } from './scoped-native-fixture-input.mjs'

const dir = dirname(fileURLToPath(import.meta.url))
const config = JSON.parse(readFileSync(join(dir, 'restricted-sdk-host.config.json'), 'utf8'))
const exact = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key))
const inside = (root, path) => {
  const rel = relative(root, path)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}
const fail = message => { throw Error(message) }

async function launch() {
  const [option, requestedHome, installFlag, install, ...extra] = process.argv.slice(2)
  if (option !== '--home' || installFlag !== '--install' || extra.length ||
      !isAbsolute(requestedHome ?? '') || !isAbsolute(install ?? '')) {
    fail('usage: restricted-sdk-host.mjs --home <new absolute directory> --install <trusted DSH CLI package directory>')
  }
  const leaf = basename(requestedHome)
  if (!/^dsh-team-probe-[A-Za-z0-9_-]+$/.test(leaf)) fail('home must have a dsh-team-probe- name')
  const home = join(realpathSync(dirname(resolve(requestedHome))), leaf)
  if (process.platform === 'win32' && !/^[a-z]:\\/i.test(home)) fail('home must be on a local drive')
  const blocked = [realpathSync(join(dir, '..')), process.env.DSH_HOME, process.env.DSH_PROFILE_DIR,
    ...(process.env.USERPROFILE || process.env.HOME ? [join(process.env.USERPROFILE || process.env.HOME, '.dsh')] : [])]
  if (blocked.filter(Boolean).some(root => {
    let canonical
    try { canonical = realpathSync(root) } catch { canonical = resolve(root) }
    return inside(canonical, home)
  })) fail('home must be outside the workspace and existing DSH profiles')
  const cli = JSON.parse(readFileSync(join(install, 'package.json'), 'utf8'))
  if (cli.name !== '@deepseek-ai/dsh' || cli.version !== config.version || cli.bin?.dsh !== 'lib/bin.js') {
    fail('unexpected DSH CLI version or entrypoint')
  }
  // Atomic, exclusive creation: refuse pre-existing homes (including junctions and saved overrides).
  mkdirSync(home, { mode: 0o700 })
  const env = { DSH_HOME: home, HOME: home, USERPROFILE: home, TEMP: home, TMP: home, TMPDIR: home,
    APPDATA: home, LOCALAPPDATA: home, ELECTRON_RUN_AS_NODE: '1' }
  if (process.platform === 'win32') {
    if (!process.env.SystemRoot) fail('SystemRoot is required')
    env.SystemRoot = process.env.SystemRoot
  }
  const child = spawn(process.execPath, [join(install, 'lib/bin.js'), '--profile', config.profile,
    ...config.patches.flatMap(patch => ['--patch', join(dir, patch)])], {
    cwd: home, env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  })
  let childDone = false
  let expectedExit = false
  const kill = () => { if (!childDone) child.kill() }
  const stop = (code, message) => {
    if (message) process.stderr.write(`restricted SDK host: ${message}\n`)
    process.exitCode = code
    process.stdin.destroy()
    kill()
  }
  process.once('SIGINT', () => stop(130))
  process.once('SIGTERM', () => stop(143))
  process.stdout.on('error', () => stop(1, 'control output closed'))
  child.once('error', () => stop(1, 'could not launch child'))
  child.stdin.on('error', () => { if (!expectedExit) stop(1, 'child input closed') })
  child.once('exit', (code, signal) => {
    childDone = true
    if ((!expectedExit || code !== 0 || signal) && !process.exitCode) stop(1, 'child exited unexpectedly')
  })
  child.stdout.pipe(process.stdout, { end: false })

  let initialized = false
  const sessions = new Set()
  let scopedRuleId = null
  let lastId = 0
  const handle = async line => {
    const req = JSON.parse(line)
    if (!exact(req, ['jsonrpc', 'id', 'method', 'params']) || req.jsonrpc !== '2.0' ||
        !Number.isSafeInteger(req.id) || req.id <= lastId) fail('invalid request envelope or non-increasing id')
    lastId = req.id
    const p = req.params
    let params
    if (req.method === 'initialize' && !initialized && exact(p, ['provider', 'model']) &&
        p.provider === config.provider && p.model === config.model) {
      initialized = true
      params = { cwd: home, provider: config.provider, model: config.model }
    } else if (initialized && req.method === 'session/prompt' && exact(p, ['sessionId', 'contentBlocks']) &&
        typeof p.sessionId === 'string' && /^isolated-role-(reader|reviewer)(?:-second|-run(?:[1-9]|[12][0-9]|3[0-2]))?$/.test(p.sessionId) &&
        !sessions.has(p.sessionId) && Array.isArray(p.contentBlocks) && p.contentBlocks.length === 1 &&
        exact(p.contentBlocks[0], ['type', 'text']) && p.contentBlocks[0].type === 'text') {
      const reader = p.sessionId.startsWith('isolated-role-reader')
      const text = p.contentBlocks[0].text
      const legacy = reader ? 'offline-reader:published-v2' : 'offline-reviewer:published-v2:reader-deny'
      const scopedRole = p.sessionId === 'isolated-role-reader' ? 'reader'
        : p.sessionId === 'isolated-role-reviewer-run32' ? 'reviewer' : null
      const scope = leaf === 'dsh-team-probe-timed-research-stdio' && scopedRole
        ? readScopedNativeFixtureInput(text, scopedRole) : null
      const scoped = scope !== null && (scopedRole === 'reader' ? sessions.size === 0 : scopedRuleId === scope)
      if ((scopedRuleId === null && text === legacy) || scoped) {
        if (scoped && scopedRole === 'reader') scopedRuleId = scope
        params = { sessionId: p.sessionId, contentBlocks: [{ type: 'text', text }] }
        sessions.add(p.sessionId)
      }
    } else if (initialized && req.method === 'session/wait' && exact(p, ['sessionId']) && sessions.has(p.sessionId)) {
      params = { sessionId: p.sessionId }
    }
    const frame = JSON.stringify(params ? { jsonrpc: '2.0', id: req.id, method: req.method, params } :
      { jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'request denied by restricted host' } }) + '\n'
    const stream = params ? child.stdin : process.stdout
    if (!stream.write(frame)) await once(stream, 'drain')
  }
  const limit = 4096
  let pending = Buffer.alloc(0)
  try {
    for await (const chunk of process.stdin) {
      let start = 0
      while (start < chunk.length) {
        const end = chunk.indexOf(10, start)
        const part = chunk.subarray(start, end < 0 ? chunk.length : end)
        if (part.length + pending.length > limit) fail('control frame too large')
        pending = Buffer.concat([pending, part])
        if (end < 0) break
        await handle(new TextDecoder('utf-8', { fatal: true }).decode(pending))
        pending = Buffer.alloc(0)
        start = end + 1
      }
    }
    if (pending.length && !process.exitCode) fail('unterminated control frame')
    if (!childDone && !process.exitCode) {
      expectedExit = true
      child.stdin.end()
      setTimeout(() => { if (!childDone) stop(1, 'child did not stop after EOF') }, 3000).unref()
    }
  } catch {
    if (!process.exitCode) stop(1, 'invalid control stream')
  }
}

try { await launch() }
catch (error) {
  process.stderr.write(`restricted SDK host: ${error.message}\n`)
  process.exitCode = 1
}
