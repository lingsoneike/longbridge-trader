// White-box tests for lib/tooling.js: tool registration, the actionable-error
// wrapper, enum naming and the timeout/definitive-result distinction that decides
// whether an unknown order outcome is retried or reported.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { suite } from './_harness.mjs'

// lib/tooling.js imports the host's `defineTool` at module load. Under plain
// `node` the installed DSH package is not on the resolution path, so point the
// module's documented DSH_INSTALL_DIR override at a throwaway stub install.
const root = mkdtempSync(join(tmpdir(), 'lbt-tooling-'))
const stubDir = join(root, 'dsh-tools', 'lib')
mkdirSync(stubDir, { recursive: true })
writeFileSync(
  join(stubDir, 'index.js'),
  'export function defineTool(options) { return { ...options, __stub: true } }\n',
  'utf8',
)

const savedEnv = process.env.DSH_INSTALL_DIR
const hadResources = Object.hasOwn(process, 'resourcesPath')
const savedResources = process.resourcesPath
process.env.DSH_INSTALL_DIR = join(root, 'dsh')
try {
  process.resourcesPath = join(root, 'resources')
} catch {
  // plain node: property may be read-only
}
const tooling = await import('../../lib/tooling.js')
// loadDshTools() already ran and cached defineTool; put the environment back.
if (savedEnv === undefined) delete process.env.DSH_INSTALL_DIR
else process.env.DSH_INSTALL_DIR = savedEnv
if (hadResources) process.resourcesPath = savedResources
else {
  try {
    delete process.resourcesPath
  } catch {
    // read-only
  }
}

const { TEXT_OUTPUT, enumName, isNetworkError, tool, withTimeout } = tooling
const s = suite('tooling')

s.test('enumName maps a value to its key and falls back to the raw string', () => {
  const TABLE = { PAPER: 'paper', LIVE: 'live' }
  assert.equal(enumName(TABLE, 'paper'), 'PAPER')
  assert.equal(enumName(TABLE, 'live'), 'LIVE')
  assert.equal(enumName(TABLE, 'sandbox'), 'sandbox')
  assert.equal(enumName(TABLE, undefined), 'undefined')
  assert.equal(enumName({ A: 1, B: 1 }, 1), 'A')
  assert.equal(enumName(null, 'paper'), 'paper')
  assert.equal(enumName(undefined, 42), '42')
})

s.test('TEXT_OUTPUT renders a value as one text block', () => {
  assert.deepEqual(TEXT_OUTPUT.schema, { type: 'string' })
  assert.deepEqual(TEXT_OUTPUT.render({}, 'hello'), [{ type: 'text', text: 'hello' }])
  assert.deepEqual(TEXT_OUTPUT.render(null, ''), [{ type: 'text', text: '' }])
})

s.test('isNetworkError classifies transport failures as unknown outcomes', () => {
  assert.equal(isNetworkError(null), false)
  assert.equal(isNetworkError(undefined), false)
  assert.equal(isNetworkError({}), false)
  for (const code of ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET']) {
    assert.equal(isNetworkError({ code }), true, `code ${code}`)
  }
  assert.equal(isNetworkError({ code: 'ECONNRETRY' }), true)
  assert.equal(isNetworkError({ message: 'socket hang up' }), true)
  assert.equal(isNetworkError({ message: 'network down' }), true)
  assert.equal(isNetworkError({ message: 'fetch failed' }), true)
  assert.equal(isNetworkError({ message: 'request aborted' }), true)
  assert.equal(isNetworkError({ code: 'EBADF', message: 'bad file descriptor' }), false)
  assert.equal(isNetworkError({ code: 'EINVAL', message: 'invalid argument' }), false)
})

s.test('withTimeout resolves when the promise settles in time', async () => {
  assert.equal(await withTimeout(Promise.resolve(7), 1000, 'quote'), 7)
})

s.test('withTimeout turns a silent promise into a TIMEOUT / not-definitive error', async () => {
  await assert.rejects(
    withTimeout(new Promise(() => {}), 15, 'place order'),
    (error) => {
      assert.equal(error.code, 'TIMEOUT')
      assert.equal(error.definitive, false)
      assert.equal(error.message, 'place order 超时（15ms），结果未知。')
      return true
    },
  )
})

s.test('withTimeout marks a business rejection definitive and a transport one unknown', async () => {
  const refused = Object.assign(new Error('broker said no'), { code: 'ORDER_REFUSED' })
  await assert.rejects(withTimeout(Promise.reject(refused), 1000, 'order'), (error) => {
    assert.equal(error, refused)
    assert.equal(error.definitive, true)
    return true
  })
  const transport = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
  await assert.rejects(withTimeout(Promise.reject(transport), 1000, 'order'), (error) => {
    assert.equal(error, transport)
    assert.equal(error.definitive, false)
    return true
  })
})

s.test('withTimeout keeps an explicit definitive flag', async () => {
  const decided = Object.assign(new Error('already classified'), { definitive: false, code: 'X' })
  await assert.rejects(withTimeout(Promise.reject(decided), 1000, 'x'), (error) => error.definitive === false)
})

s.test('tool wraps a handler and returns the host tool definition', async () => {
  const defined = tool({ name: 'lb_demo', execute: async (args, exec) => ({ args, exec }) })
  assert.equal(defined.name, 'lb_demo')
  assert.equal(defined.__stub, true)
  assert.equal(typeof defined.execute, 'function')
  assert.deepEqual(await defined.execute({ a: 1 }, { b: 2 }), { args: { a: 1 }, exec: { b: 2 } })
})

s.test('tool passes our own coded errors through unchanged', async () => {
  const coded = new Error('[CREW_SCOPE] 团队 CR000001 只负责 PL000001，不能操作 PL000002。')
  const defined = tool({ name: 'lb_x', execute: async () => { throw coded } })
  await assert.rejects(defined.execute({}, {}), (error) => error === coded)
})

s.test('tool converts an uncoded error into an actionable sentence', async () => {
  const defined = tool({ name: 'lb_x', execute: async () => { throw new Error('boom') } })
  await assert.rejects(defined.execute({}, {}), { message: 'boom' })
  const openapi = tool({
    name: 'lb_y',
    execute: async () => { throw new Error('request failed code=401001 expired') },
  })
  await assert.rejects(openapi.execute({}, {}), {
    message: '凭证无效或已过期（OpenAPI 401001），请在长桥开发者平台重新生成 Access Token。',
  })
})

s.test('tool keeps a coded message thrown as a plain string', async () => {
  const defined = tool({ name: 'lb_x', execute: async () => { throw '[PERSIST_FAILED] 写不进磁盘' } })
  await assert.rejects(defined.execute({}, {}), (error) => {
    assert.ok(error instanceof Error)
    assert.equal(error.message, '[PERSIST_FAILED] 写不进磁盘')
    return true
  })
})

s.test('loadDshTools rethrows when no candidate installation exists', async () => {
  const saved = process.env.DSH_INSTALL_DIR
  const had = Object.hasOwn(process, 'resourcesPath')
  const savedRes = process.resourcesPath
  // dshToolsCandidates uses path.dirname(DSH_INSTALL_DIR), so the parent must
  // be missing too.
  process.env.DSH_INSTALL_DIR = join(root, 'missing-parent', 'dsh')
  try {
    process.resourcesPath = join(root, 'missing-resources')
  } catch {
    // read-only
  }
  try {
    await assert.rejects(import('../../lib/tooling.js?missing=1'), /Cannot find package '@deepseek-ai\/dsh-tools'/)
  } finally {
    if (saved === undefined) delete process.env.DSH_INSTALL_DIR
    else process.env.DSH_INSTALL_DIR = saved
    if (had) process.resourcesPath = savedRes
    else {
      try {
        delete process.resourcesPath
      } catch {
        // read-only
      }
    }
  }
})

await s.run()
