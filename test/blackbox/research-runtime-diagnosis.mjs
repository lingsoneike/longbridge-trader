import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { REPO_ROOT, createRuntimeInstall, RUNTIME_VERSION, PACKAGE_IDS } from '../unit/_runtime-install.mjs'
import { researchPackage, researchWindowsAssets } from '../../lib/team/research-release.js'

// The fixture's `resources/app.asar` is synthetic plain bytes. When this test
// itself runs under Electron's Node, never let the runner's asar layer parse it.
if (process.versions.electron) process.noAsar = true

const DIAGNOSE = join(REPO_ROOT, 'scripts', 'diagnose-research-runtime.mjs')
const CHECK_RELEASE = join(REPO_ROOT, 'scripts', 'check-research-release.mjs')
const APPROVAL_PATH = join(REPO_ROOT, 'lib', 'team', 'research-runtime-approval.js')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const USAGE_DIAGNOSE = 'Expected no arguments or a release ID and independently recorded SHA256 pair only.\n'
const USAGE_CHECK = 'Expected a release ID and independently recorded SHA256 only.\n'
const UNAVAILABLE_CHECK = 'RESEARCH_RELEASE_UNAVAILABLE: check Desktop, build and prior runs. No worker started.\n'
const BROKEN_DEPENDENCY = 'RESEARCH_RUNTIME_DIAGNOSIS_UNAVAILABLE: diagnostic dependencies could not be loaded. No worker started.\n'
const DECOY = Object.freeze({
  LONGPORT_APP_KEY: 'decoy-app-key-must-not-leak',
  LONGPORT_APP_SECRET: 'decoy-app-secret-must-not-leak',
  LONGPORT_ACCESS_TOKEN: 'decoy-access-token-must-not-leak',
})

const ORIGINAL_FS_SOURCE = [
  "const fs = require('node:fs')",
  "const archive = process.env.LB_TEST_ASAR_PATH",
  'const realLstatSync = fs.lstatSync.bind(fs)',
  'const realStatSync = fs.statSync.bind(fs)',
  'const realReadFileSync = fs.readFileSync.bind(fs)',
  'const realRealpathSync = fs.realpathSync.bind(fs)',
  'const realRealpathNative = fs.realpathSync.native.bind(fs.realpathSync)',
  'const realOpen = fs.promises.open.bind(fs.promises)',
  'const bytes = realReadFileSync(archive)',
  'const bigStat = Object.freeze({ isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, nlink: 1n, size: BigInt(bytes.length), ino: 1n, dev: 1n, mtimeNs: 1n, ctimeNs: 1n })',
  'const smallStat = Object.freeze({ isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false, nlink: 1, size: bytes.length, ino: 1, dev: 1, mtimeMs: 1, ctimeMs: 1 })',
  'function guard(path) { if (globalThis.__lbGuardRead) globalThis.__lbGuardRead(path) }',
  'function fakeOpen() {',
  '  let offset = 0',
  '  return {',
  '    async stat() { return bigStat },',
  '    async read(buffer) {',
  '      if (offset >= bytes.length) return { bytesRead: 0, buffer }',
  '      const count = Math.min(buffer.length, bytes.length - offset)',
  '      bytes.copy(buffer, 0, offset, offset + count)',
  '      offset += count',
  '      return { bytesRead: count, buffer }',
  '    },',
  '    async close() {},',
  '  }',
  '}',
  'const realpathSync = Object.assign(function(path, ...rest) { guard(path); return realRealpathSync(path, ...rest) }, {',
  '  native(path, ...rest) { guard(path); return realRealpathNative(path, ...rest) },',
  '})',
  'module.exports = {',
  '  lstatSync(path, ...rest) { guard(path); if (path === archive) return rest[0] && rest[0].bigint ? bigStat : smallStat; return realLstatSync(path, ...rest) },',
  '  statSync(path, ...rest) { guard(path); if (path === archive) return rest[0] && rest[0].bigint ? bigStat : smallStat; return realStatSync(path, ...rest) },',
  '  readFileSync(path, ...rest) { guard(path); if (path === archive) return rest[0] === \'utf8\' ? bytes.toString(\'utf8\') : bytes; return realReadFileSync(path, ...rest) },',
  '  realpathSync,',
  '  promises: Object.assign(Object.create(fs.promises), {',
  '    open(path, flags, mode) { guard(path); if (path === archive) return Promise.resolve(fakeOpen()); return realOpen(path, flags, mode) },',
  '  }),',
  '}',
  '',
].join('\n')

const PRELOAD_SOURCE = [
  "import Module, { registerHooks, syncBuiltinESMExports } from 'node:module'",
  "import realFs from 'node:fs'",
  "import childProcess from 'node:child_process'",
  "import net from 'node:net'",
  "import http from 'node:http'",
  "import https from 'node:https'",
  "import tls from 'node:tls'",
  "import dns from 'node:dns'",
  "import dgram from 'node:dgram'",
  "import http2 from 'node:http2'",
  "import { fileURLToPath, pathToFileURL } from 'node:url'",
  "import { sep } from 'node:path'",
  '',
  'const require = Module.createRequire(import.meta.url)',
  'const wrapperPath = process.env.LB_TEST_ORIGINAL_FS',
  'require(wrapperPath)',
  'const originalWriteFileSync = realFs.writeFileSync.bind(realFs)',
  'const originalResolveFilename = Module._resolveFilename',
  'Module._resolveFilename = function(request, parent, isMain, options) {',
  "  if (request === 'original-fs') return wrapperPath",
  '  return originalResolveFilename.call(this, request, parent, isMain, options)',
  '}',
  'const violations = []',
  "const secretRoots = JSON.parse(process.env.LB_TEST_SECRET_ROOTS || '[]')",
  'const guardLog = process.env.LB_TEST_GUARD_LOG',
  'function filePath(value) {',
  '  try {',
  '    if (value instanceof URL) return fileURLToPath(value)',
  "    if (typeof value === 'string') return value",
  "    if (Buffer.isBuffer(value)) return value.toString('utf8')",
  '  } catch {}',
  '  return null',
  '}',
  "function normalized(value) { return value.replaceAll('/', sep).toLowerCase() }",
  'function isSecret(value) {',
  '  const path = filePath(value)',
  '  if (path === null) return false',
  '  const lower = normalized(path)',
  '  return secretRoots.some(root => {',
  '    const base = normalized(root)',
  '    return lower === base || lower.startsWith(base + sep)',
  '  })',
  '}',
  'function record(kind, detail) { violations.push({ kind, detail: String(detail).slice(0, 200) }) }',
  "function block(kind, detail) { record(kind, detail); throw new Error('offline diagnosis guard blocked ' + kind) }",
  "function checkRead(value) { if (isSecret(value)) block('fs-read', filePath(value)) }",
  'globalThis.__lbGuardRead = checkRead',
  "for (const name of ['readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'accessSync', 'existsSync', 'opendirSync', 'readlinkSync']) {",
  '  const original = realFs[name].bind(realFs)',
  '  realFs[name] = function(path, ...args) { checkRead(path); return original(path, ...args) }',
  '}',
  'const originalRealpathSync = realFs.realpathSync.bind(realFs)',
  'const originalRealpathNative = realFs.realpathSync.native.bind(realFs.realpathSync)',
  'const realpathSync = function(path, ...args) { checkRead(path); return originalRealpathSync(path, ...args) }',
  'realpathSync.native = function(path, ...args) { checkRead(path); return originalRealpathNative(path, ...args) }',
  'realFs.realpathSync = realpathSync',
  "for (const name of ['readFile', 'readdir', 'stat', 'lstat', 'access', 'realpath', 'opendir']) {",
  '  const original = realFs[name].bind(realFs)',
  '  realFs[name] = function(path, ...args) { checkRead(path); return original(path, ...args) }',
  '}',
  'function writeFlags(flags) {',
  '  if (flags === undefined || flags === null) return false',
  "  if (typeof flags === 'string') return /[wa+x]/u.test(flags)",
  "  if (typeof flags === 'number') {",
  '    const constants = realFs.constants',
  '    return (flags & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND)) !== 0',
  '  }',
  '  return true',
  '}',
  "for (const name of ['openSync', 'open']) {",
  '  const original = realFs[name].bind(realFs)',
  '  realFs[name] = function(path, flags, ...args) {',
  "    if (writeFlags(flags)) block('fs-write', name + ' ' + String(filePath(path) ?? ''))",
  '    checkRead(path)',
  '    return original(path, flags, ...args)',
  '  }',
  '}',
  "for (const name of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'mkdtempSync', 'rmSync', 'rmdirSync', 'unlinkSync', 'renameSync', 'copyFileSync', 'cpSync', 'symlinkSync', 'linkSync', 'chmodSync', 'fchmodSync', 'utimesSync', 'truncateSync', 'writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rm', 'rmdir', 'unlink', 'rename', 'copyFile', 'cp', 'symlink', 'link', 'chmod', 'utimes', 'truncate', 'createWriteStream']) {",
  '  const original = realFs[name].bind(realFs)',
  '  realFs[name] = function(...args) { block(\'fs-write\', name + \' \' + String(filePath(args[0]) ?? \'\')) }',
  '}',
  "for (const name of ['readFile', 'readdir', 'stat', 'lstat', 'access', 'realpath', 'opendir']) {",
  '  if (typeof realFs.promises[name] === \'function\') {',
  '    const original = realFs.promises[name].bind(realFs.promises)',
  '    realFs.promises[name] = function(path, ...args) { checkRead(path); return original(path, ...args) }',
  '  }',
  '}',
  "for (const name of ['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rm', 'rmdir', 'unlink', 'rename', 'copyFile', 'cp', 'symlink', 'link', 'chmod', 'utimes', 'truncate']) {",
  '  if (typeof realFs.promises[name] === \'function\') {',
  '    realFs.promises[name] = function(...args) { block(\'fs-write\', name + \' \' + String(filePath(args[0]) ?? \'\')) }',
  '  }',
  '}',
  'const originalPromiseOpen = realFs.promises.open.bind(realFs.promises)',
  'realFs.promises.open = function(path, flags, ...args) {',
  "  if (writeFlags(flags)) block('fs-write', 'open ' + String(filePath(path) ?? ''))",
  '  checkRead(path)',
  '  return originalPromiseOpen(path, flags, ...args)',
  '}',
  "for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {",
  '  childProcess[name] = function(...args) { block(\'spawn\', name) }',
  '}',
  'for (const [module, names] of [[net, [\'connect\', \'createConnection\']], [tls, [\'connect\']], [http, [\'request\', \'get\']], [https, [\'request\', \'get\']], [http2, [\'connect\']], [dgram, [\'createSocket\']], [dns, [\'lookup\', \'resolve\', \'resolve4\', \'resolve6\', \'resolveAny\', \'resolveCaa\', \'resolveCname\', \'resolveMx\', \'resolveNaptr\', \'resolveNs\', \'resolvePtr\', \'resolveSoa\', \'resolveSrv\', \'resolveTxt\', \'reverse\', \'lookupService\']]]) {',
  '  for (const name of names) {',
  "    if (typeof module[name] === 'function') module[name] = function(...args) { block('network', name) }",
  '  }',
  '}',
  "globalThis.fetch = function(...args) { block('network', 'fetch') }",
  "globalThis.WebSocket = function(...args) { block('network', 'WebSocket') }",
  'syncBuiltinESMExports()',
  'process.execPath = process.env.LB_TEST_EXEC_PATH',
  "if (!process.versions.electron) Object.defineProperty(process.versions, 'electron', { value: process.env.LB_TEST_ELECTRON_VERSION || '39.0.0-fixture', writable: true, configurable: true, enumerable: true })",
  'const asar = process.env.LB_TEST_ASAR_PATH',
  'const unpacked = process.env.LB_TEST_UNPACKED_ROOT',
  'const fsProxySource = [',
  '  "import * as real from \'node:fs\'",',
  '  "import { join } from \'node:path\'",',
  "  'const ASAR = ' + JSON.stringify(asar),",
  "  'const UNPACKED = ' + JSON.stringify(unpacked),",
  "  'const SEP = String.fromCharCode(92)',",
  "  'const under = (path, base) => path === base || path.startsWith(base + SEP)',",
  "  'const tail = (path, base) => path.slice(base.length).replace(/^[\\\\\\\\/]+/u, \\'\\')',",
  "  'const physical = path => typeof path === \\'string\\' && under(path, ASAR) ? (tail(path, ASAR) ? join(UNPACKED, tail(path, ASAR)) : UNPACKED) : path',",
  "  'const virtual = path => typeof path === \\'string\\' && under(path, UNPACKED) ? (tail(path, UNPACKED) ? join(ASAR, tail(path, UNPACKED)) : ASAR) : path',",
  "  'const statSync = (path, ...rest) => real.statSync(physical(path), ...rest)',",
  "  'const lstatSync = (path, ...rest) => real.lstatSync(physical(path), ...rest)',",
  "  'const readFileSync = (path, ...rest) => real.readFileSync(physical(path), ...rest)',",
  "  'const readdirSync = (path, ...rest) => real.readdirSync(physical(path), ...rest)',",
  "  'const accessSync = (path, ...rest) => real.accessSync(physical(path), ...rest)',",
  "  'const existsSync = path => real.existsSync(physical(path))',",
  "  'const openSync = (path, ...rest) => real.openSync(physical(path), ...rest)',",
  "  'const realpathSync = (path, ...rest) => virtual(real.realpathSync(physical(path), ...rest))',",
  "  'realpathSync.native = (path, ...rest) => virtual(real.realpathSync.native(physical(path), ...rest))',",
  "  'export { statSync, lstatSync, readFileSync, readdirSync, accessSync, existsSync, openSync, realpathSync }',",
  "  'export default { statSync, lstatSync, readFileSync, readdirSync, accessSync, existsSync, openSync, realpathSync }',",
  "].join('\\n')",
  "const proxyUrl = 'data:text/javascript;base64,' + Buffer.from(fsProxySource).toString('base64')",
  "const approvalsText = process.env.LB_TEST_APPROVALS || ''",
  'const approvals = approvalsText ? JSON.parse(approvalsText) : null',
  'const approvalUrl = pathToFileURL(process.env.LB_TEST_APPROVAL_PATH).href',
  "const failImport = process.env.LB_TEST_FAIL_IMPORT === '1'",
  'registerHooks({',
  '  resolve(specifier, context, next) {',
  "    if (failImport && specifier.includes('research-native-sdk-runtime.js')) {",
  "      throw new Error('simulated broken dependency at C:/private/secret/path.js')",
  '    }',
  "    if (specifier === 'node:fs' && context.parentURL && context.parentURL.includes('/lib/team/research-native-sdk-runtime.js')) {",
  '      return { url: proxyUrl, shortCircuit: true }',
  '    }',
  '    return next(specifier, context)',
  '  },',
  '  load(url, context, next) {',
  '    if (approvals && url === approvalUrl) {',
  '      const result = next(url, context)',
  '      const raw = result.source',
  "      const source = typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')",
  "      const anchor = /^const approvals = Object\\.freeze\\(\\[[^\\r\\n]*\\]\\);?[ \\t]*$/mu",
  "      const found = source.match(new RegExp(anchor.source, 'gmu'))",
  "      if (!found || found.length !== 1) throw new Error('approval anchor not unique')",
  "      const replacement = 'const approvals = Object.freeze(' + JSON.stringify(approvals) + ')'",
  "      return { format: 'module', source: source.replace(anchor, replacement), shortCircuit: true }",
  '    }',
  '    return next(url, context)',
  '  },',
  '})',
  'process.on(\'exit\', () => {',
  '  try { originalWriteFileSync(guardLog, JSON.stringify({ violations })) } catch {}',
  '})',
  '',
].join('\n')

function createHarness(t, installOptions = {}) {
  const canonicalTmp = realpathSync.native(tmpdir())
  const install = createRuntimeInstall(installOptions)
  const root = mkdtempSync(join(canonicalTmp, 'lb-diag-'))
  const home = join(root, 'home')
  const harness = join(root, 'harness')
  mkdirSync(join(home, '.longbridge'), { recursive: true })
  mkdirSync(join(home, 'AppData', 'Roaming', 'Longbridge'), { recursive: true })
  mkdirSync(harness)
  writeFileSync(join(home, '.longbridge', 'credentials.json'), JSON.stringify(DECOY), { flag: 'wx' })
  writeFileSync(join(home, 'AppData', 'Roaming', 'Longbridge', 'token.txt'), DECOY.LONGPORT_ACCESS_TOKEN, { flag: 'wx' })
  const wrapperPath = join(harness, 'original-fs.cjs')
  const preloadPath = join(harness, 'preload.mjs')
  writeFileSync(wrapperPath, ORIGINAL_FS_SOURCE, { flag: 'wx' })
  writeFileSync(preloadPath, PRELOAD_SOURCE, { flag: 'wx' })

  let cleaned = false
  t.after(() => {
    if (cleaned) return
    cleaned = true
    install.cleanup()
    assert.equal(dirname(root), canonicalTmp)
    assert(basename(root).startsWith('lb-diag-'))
    rmSync(root, { recursive: true, force: true })
  })

  const harnessApi = {
    install,
    root,
    home,
    harness,
    wrapperPath,
    preloadPath,
    run(script, args = [], options = {}) {
      const guardLog = join(harness, 'guard-' + randomBytes(6).toString('hex') + '.json')
      const env = {
        ...process.env,
        ...DECOY,
        HOME: home,
        USERPROFILE: home,
        APPDATA: join(home, 'AppData', 'Roaming'),
        LOCALAPPDATA: join(home, 'AppData', 'Local'),
        TEMP: join(home, 'Temp'),
        TMP: join(home, 'Temp'),
        ELECTRON_RUN_AS_NODE: '1',
        // The staged installation is plain files on disk. Never let an Electron
        // test runner try to open its own app.asar when the child starts.
        ELECTRON_NO_ASAR: '1',
        LB_TEST_EXEC_PATH: options.execPath ?? install.executable,
        LB_TEST_ELECTRON_VERSION: '39.0.0-fixture',
        LB_TEST_ASAR_PATH: install.asarPath,
        LB_TEST_UNPACKED_ROOT: install.unpackedRoot,
        LB_TEST_ORIGINAL_FS: wrapperPath,
        LB_TEST_APPROVAL_PATH: APPROVAL_PATH,
        LB_TEST_SECRET_ROOTS: JSON.stringify([join(home, '.longbridge'), join(home, 'AppData', 'Roaming', 'Longbridge')]),
        LB_TEST_GUARD_LOG: guardLog,
        LB_TEST_APPROVALS: options.approvals ? JSON.stringify(options.approvals) : '',
        LB_TEST_FAIL_IMPORT: options.failImport ? '1' : '',
      }
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(preloadPath).href, script, ...args], {
        cwd: REPO_ROOT,
        env,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
      })
      assert.equal(result.error, undefined)
      assert.equal(result.signal, null)
      let guard
      try {
        guard = JSON.parse(readFileSync(guardLog, 'utf8'))
      } catch {
        const firstLine = String(result.stderr ?? '').split(/\r?\n/u)[0].slice(0, 200)
        assert.fail(`guard log missing; child exit=${result.status}; first stderr line: ${firstLine}`)
      }
      return { ...result, guard }
    },
  }
  return harnessApi
}

function fixtureIdentity(install) {
  const assets = researchWindowsAssets.map(name => [name, sha256(readFileSync(join(REPO_ROOT, 'lib', 'team', name)))])
  return {
    version: RUNTIME_VERSION,
    adapter: 'sdk-v1',
    desktopSha256: sha256(readFileSync(install.executable)),
    asarSha256: sha256(readFileSync(install.asarPath)),
    assetsSha256: sha256(JSON.stringify(assets)),
  }
}

function stageRelease(harness, id = randomBytes(16).toString('hex')) {
  const stage = join(harness.home, 'AppData', 'Local', 'LongbridgeResearch', id)
  mkdirSync(join(stage, 'homes'), { recursive: true })
  const executable = join(stage, 'ResearchWindows.exe')
  writeFileSync(executable, 'offline synthetic release executable\n', { flag: 'wx' })
  writeFileSync(join(stage, 'package.json'), researchPackage, { flag: 'wx' })
  for (const name of researchWindowsAssets) {
    copyFileSync(join(REPO_ROOT, 'lib', 'team', name), join(stage, name))
  }
  return { id, stage, executable, sha256: sha256(readFileSync(executable)) }
}

function assertBoundedDto(result) {
  assert.equal(result.stderr, '')
  assert.equal(result.stdout.endsWith('\n'), true)
  assert.equal(result.stdout.indexOf('\n'), result.stdout.length - 1)
  assert(result.stdout.length <= 512, 'diagnosis output must stay bounded')
  const dto = JSON.parse(result.stdout)
  assert.deepEqual(Object.keys(dto), ['schemaVersion', 'runtime', 'release', 'validation'])
  assert.equal(dto.schemaVersion, 1)
  assert.deepEqual(Object.keys(dto.runtime), ['version', 'adapter', 'reason'])
  assert.deepEqual(Object.keys(dto.release), ['requested', 'status', 'reason'])
  assert.deepEqual(Object.keys(dto.validation), ['status'])
  assert.equal(typeof dto.release.requested, 'boolean')
  assert(['matched', 'unknown-version', 'component-mismatch', 'unavailable'].includes(dto.runtime.reason))
  if (dto.runtime.reason === 'matched') {
    assert(['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4'].includes(dto.runtime.version))
    assert.equal(dto.runtime.adapter, 'sdk-v1')
  } else {
    assert.equal(dto.runtime.version, null)
    assert.equal(dto.runtime.adapter, null)
  }
  assert(['passed', 'failed', 'not-run'].includes(dto.release.status))
  assert(['matched', 'release-mismatch', 'not-requested'].includes(dto.release.reason))
  assert.equal(dto.release.requested, dto.release.status !== 'not-run')
  if (!dto.release.requested) {
    assert.equal(dto.release.status, 'not-run')
    assert.equal(dto.release.reason, 'not-requested')
  } else {
    assert.equal(dto.release.status === 'passed', dto.release.reason === 'matched')
  }
  assert(['approved', 'unverified', 'failed', 'not-run'].includes(dto.validation.status))
  if (dto.runtime.reason !== 'matched') assert.equal(dto.validation.status, 'not-run')
  return dto
}

function assertCleanRun(result, harness, forbidden = []) {
  assert.deepEqual(result.guard.violations, [])
  for (const token of [harness.root, harness.home, harness.install.root, ...Object.values(DECOY), ...forbidden]) {
    assert.equal(result.stdout.includes(token), false, 'stdout leaked forbidden token ' + token)
    assert.equal(result.stderr.includes(token), false, 'stderr leaked forbidden token ' + token)
  }
}

test('1.3 a statically matched installation reports bounded JSON and exits 0 unapproved', t => {
  const harness = createHarness(t)
  const result = harness.run(DIAGNOSE)
  assert.equal(result.status, 0)
  const dto = assertBoundedDto(result)
  assert.deepEqual(dto, {
    schemaVersion: 1,
    runtime: { version: RUNTIME_VERSION, adapter: 'sdk-v1', reason: 'matched' },
    release: { requested: false, status: 'not-run', reason: 'not-requested' },
    validation: { status: 'unverified' },
  })
  assertCleanRun(result, harness)
  assert.equal(readFileSync(harness.install.executable, 'utf8'), 'synthetic desktop executable fixture\n')
})

test('1.3 missing approval evidence keeps validation unverified while a valid release passes', t => {
  const harness = createHarness(t)
  const release = stageRelease(harness)
  const result = harness.run(DIAGNOSE, [release.id, release.sha256])
  assert.equal(result.status, 0)
  const dto = assertBoundedDto(result)
  assert.deepEqual(dto, {
    schemaVersion: 1,
    runtime: { version: RUNTIME_VERSION, adapter: 'sdk-v1', reason: 'matched' },
    release: { requested: true, status: 'passed', reason: 'matched' },
    validation: { status: 'unverified' },
  })
  assertCleanRun(result, harness, ['LongbridgeResearch', release.stage])
})

test('1.3 a synthetic in-memory Host approval is reported approved and original CLI exits 0', t => {
  const harness = createHarness(t)
  const release = stageRelease(harness)
  const approvals = [fixtureIdentity(harness.install)]
  const diagnostic = harness.run(DIAGNOSE, [release.id, release.sha256], { approvals })
  assert.equal(diagnostic.status, 0)
  const dto = assertBoundedDto(diagnostic)
  assert.deepEqual(dto.release, { requested: true, status: 'passed', reason: 'matched' })
  assert.deepEqual(dto.validation, { status: 'approved' })
  assertCleanRun(diagnostic, harness, ['LongbridgeResearch', release.stage])

  const original = harness.run(CHECK_RELEASE, [release.id, release.sha256], { approvals })
  assert.equal(original.status, 0)
  assert.equal(original.stderr, '')
  assert.equal(original.stdout, 'PASS: installed runtime, executable digest, package, ' + researchWindowsAssets.length + ' assets and empty run directory. No worker started.\n')
  assertCleanRun(original, harness, ['LongbridgeResearch', release.stage])
})

test('1.3 original release CLI preserves misuse exit 2 and unavailable exit 1 without side effects', t => {
  const harness = createHarness(t)
  for (const args of [[], ['only-one'], ['a'.repeat(31), 'b'.repeat(64)], ['g'.repeat(32), 'b'.repeat(64)], ['a'.repeat(32), 'B'.repeat(64)], ['a'.repeat(32), 'b'.repeat(63)], ['a'.repeat(32), 'b'.repeat(64), 'extra']]) {
    const result = harness.run(CHECK_RELEASE, args)
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr, USAGE_CHECK)
    assertCleanRun(result, harness)
  }
  const missing = harness.run(CHECK_RELEASE, ['f'.repeat(32), 'a'.repeat(64)])
  assert.equal(missing.status, 1)
  assert.equal(missing.stdout, '')
  assert.equal(missing.stderr, UNAVAILABLE_CHECK)
  assertCleanRun(missing, harness)

  const release = stageRelease(harness)
  const unapproved = harness.run(CHECK_RELEASE, [release.id, release.sha256])
  assert.equal(unapproved.status, 1)
  assert.equal(unapproved.stdout, '')
  assert.equal(unapproved.stderr, UNAVAILABLE_CHECK)
  assertCleanRun(unapproved, harness, ['LongbridgeResearch', release.stage])
})

test('1.3 release digest, asset or extra-file mismatch fails without echoing local information', t => {
  const harness = createHarness(t)
  const release = stageRelease(harness)
  const wrongDigest = harness.run(DIAGNOSE, [release.id, '0'.repeat(64)])
  assert.equal(wrongDigest.status, 1)
  let dto = assertBoundedDto(wrongDigest)
  assert.deepEqual(dto.release, { requested: true, status: 'failed', reason: 'release-mismatch' })
  assert.deepEqual(dto.validation, { status: 'unverified' })
  assertCleanRun(wrongDigest, harness, ['LongbridgeResearch', release.stage])

  writeFileSync(join(release.stage, 'research-model-transport.js'), 'tampered\n')
  const tampered = harness.run(DIAGNOSE, [release.id, release.sha256])
  assert.equal(tampered.status, 1)
  dto = assertBoundedDto(tampered)
  assert.deepEqual(dto.release, { requested: true, status: 'failed', reason: 'release-mismatch' })
  assertCleanRun(tampered, harness, ['LongbridgeResearch', release.stage])

  const fresh = stageRelease(harness)
  writeFileSync(join(fresh.stage, 'unexpected-extra.json'), '{}\n')
  const extra = harness.run(DIAGNOSE, [fresh.id, fresh.sha256])
  assert.equal(extra.status, 1)
  dto = assertBoundedDto(extra)
  assert.deepEqual(dto.release, { requested: true, status: 'failed', reason: 'release-mismatch' })
  assertCleanRun(extra, harness, ['LongbridgeResearch', fresh.stage])
})

test('1.3 unknown version and mixed components are reduced to fixed reasons and exit 1', t => {
  const unknown = createHarness(t, { version: '0.3.0-rc.5' })
  const unknownResult = unknown.run(DIAGNOSE)
  assert.equal(unknownResult.status, 1)
  let dto = assertBoundedDto(unknownResult)
  assert.deepEqual(dto, {
    schemaVersion: 1,
    runtime: { version: null, adapter: null, reason: 'unknown-version' },
    release: { requested: false, status: 'not-run', reason: 'not-requested' },
    validation: { status: 'not-run' },
  })
  assertCleanRun(unknownResult, unknown, ['0.3.0-rc.5', 'rc.5'])

  const mixed = createHarness(t, { version: RUNTIME_VERSION, versions: { 'dsh-tools': '0.3.0-rc.1' } })
  const mixedResult = mixed.run(DIAGNOSE)
  assert.equal(mixedResult.status, 1)
  dto = assertBoundedDto(mixedResult)
  assert.deepEqual(dto, {
    schemaVersion: 1,
    runtime: { version: null, adapter: null, reason: 'component-mismatch' },
    release: { requested: false, status: 'not-run', reason: 'not-requested' },
    validation: { status: 'not-run' },
  })
  assertCleanRun(mixedResult, mixed, ['0.3.0-rc.4', '0.3.0-rc.1', 'rc.4', 'rc.1', 'dsh-tools'])

  const release = stageRelease(mixed)
  const mixedRelease = mixed.run(DIAGNOSE, [release.id, release.sha256], { approvals: [fixtureIdentity(mixed.install)] })
  assert.equal(mixedRelease.status, 1)
  dto = assertBoundedDto(mixedRelease)
  assert.deepEqual(dto.runtime, { version: null, adapter: null, reason: 'component-mismatch' })
  assert.deepEqual(dto.release, { requested: true, status: 'passed', reason: 'matched' })
  assert.deepEqual(dto.validation, { status: 'not-run' })
  assertCleanRun(mixedRelease, mixed, ['LongbridgeResearch', release.stage, '0.3.0-rc.4', '0.3.0-rc.1'])
})

test('1.3 unavailable runtime stays bounded and broken dependencies do not leak paths', t => {
  const harness = createHarness(t)
  const unavailable = harness.run(DIAGNOSE, [], { execPath: join(harness.harness, 'missing.exe') })
  assert.equal(unavailable.status, 1)
  const dto = assertBoundedDto(unavailable)
  assert.deepEqual(dto, {
    schemaVersion: 1,
    runtime: { version: null, adapter: null, reason: 'unavailable' },
    release: { requested: false, status: 'not-run', reason: 'not-requested' },
    validation: { status: 'not-run' },
  })
  assertCleanRun(unavailable, harness, ['missing.exe'])

  const broken = harness.run(DIAGNOSE, [], { failImport: true })
  assert.equal(broken.status, 1)
  assert.equal(broken.stdout, '')
  assert.equal(broken.stderr, BROKEN_DEPENDENCY)
  assertCleanRun(broken, harness, ['C:/private', 'secret', 'path.js', REPO_ROOT])
})

test('1.3 argument misuse is fixed stderr exit 2 with no output or side effects', t => {
  const harness = createHarness(t)
  for (const args of [['only-one'], ['a'.repeat(31), 'b'.repeat(64)], ['g'.repeat(32), 'b'.repeat(64)], ['a'.repeat(32), 'B'.repeat(64)], ['a'.repeat(32), 'b'.repeat(63)], ['a'.repeat(32), 'b'.repeat(64), 'extra'], ['--help']]) {
    const result = harness.run(DIAGNOSE, args)
    assert.equal(result.status, 2)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr, USAGE_DIAGNOSE)
    assertCleanRun(result, harness)
  }
  const validRelease = stageRelease(harness)
  const validMixed = harness.run(DIAGNOSE, [validRelease.id, validRelease.sha256, 'extra'])
  assert.equal(validMixed.status, 2)
  assert.equal(validMixed.stdout, '')
  assert.equal(validMixed.stderr, USAGE_DIAGNOSE)
  assertCleanRun(validMixed, harness, ['LongbridgeResearch', validRelease.stage])
})
