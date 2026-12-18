// Synthetic Desktop installation for the isolated research runtime tests.
// Only external system state is simulated: process.execPath/platform/versions
// and the virtual app.asar directory view. The runtime modules under test are
// loaded from their real source files (or, for the pre-change baseline, from
// the recorded git commit in memory); none of their logic is replaced.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, rmdirSync,
  symlinkSync, writeFileSync,
} from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const runtimePath = join(repoRoot, 'lib', 'team', 'research-native-sdk-runtime.js')
const approvalPath = join(repoRoot, 'lib', 'team', 'research-runtime-approval.js')
const requireHere = createRequire(import.meta.url)

// Electron's patched node:fs can resolve junctions and app.asar paths
// differently. Cleanup must target the real temporary filesystem tree only.
function cleanupFilesystem() {
  if (!process.versions.electron) return { rmSync, rmdirSync, lstatSync, existsSync }
  try {
    const original = requireHere('original-fs')
    return {
      rmSync: original.rmSync, rmdirSync: original.rmdirSync,
      lstatSync: original.lstatSync, existsSync: original.existsSync,
    }
  } catch {
    return { rmSync, rmdirSync, lstatSync, existsSync }
  }
}

export const REPO_ROOT = repoRoot
export const RUNTIME_URL = pathToFileURL(runtimePath).href
export const APPROVAL_URL = pathToFileURL(approvalPath).href
export const BASELINE_COMMIT = '84dbaa82398cf4956ea76a11d050566a30f11677'
export const BASELINE_VERSION = '0.3.0-rc.1'
export const RUNTIME_VERSION = '0.3.0-rc.4'
export const PACKAGE_IDS = Object.freeze([
  'dsh', 'dsh-llm', 'dsh-sdk-minimal', 'dsh-agent-loop', 'dsh-tools', 'dsh-sdk-jsonrpc-server',
])
export const PATCH_TARGETS = Object.freeze([
  'deepseek-llm-api-extensions', 'session-log-deepseek', 'plugin-package-inventory-deepseek',
  'llm-deepseek', 'tool-fs', 'deepseek-auth', 'terminal-bash', 'terminal-pwsh',
  'persistent-bash', 'persistent-pwsh', 'mcp-resources', 'llm-retry', 'compaction-basic',
  'image-offload',
])
const packageNames = Object.freeze({
  dsh: '@deepseek-ai/dsh',
  'dsh-llm': '@deepseek-ai/dsh-llm',
  'dsh-sdk-minimal': '@deepseek-ai/dsh-sdk-minimal',
  'dsh-agent-loop': '@deepseek-ai/dsh-agent-loop',
  'dsh-tools': '@deepseek-ai/dsh-tools',
  'dsh-sdk-jsonrpc-server': '@deepseek-ai/dsh-sdk-jsonrpc-server',
})
const aliases = ['DSH_HOME', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR']

export function manifestFor(id, version) {
  if (!PACKAGE_IDS.includes(id)) throw new Error(`unknown fixture package ${id}`)
  const manifest = { name: packageNames[id], version }
  if (id === 'dsh') manifest.bin = { dsh: 'lib/bin.js' }
  if (id === 'dsh-llm') manifest.exports = { '.': { default: './lib/index.js' } }
  return manifest
}

export function defaultPatchText(targets = PATCH_TARGETS) {
  return ['# synthetic sdk-minimal patch fixture', ...targets.map(id => `- id: ${id}`), ''].join('\n')
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function writePackage(directory, id, version) {
  writeJson(join(directory, 'package.json'), manifestFor(id, version))
}

function processView(root, executable) {
  const env = Object.fromEntries(aliases.map(key => [key, root]))
  env.SystemRoot = typeof process.env.SystemRoot === 'string' && process.env.SystemRoot.length > 0
    ? process.env.SystemRoot : 'C:\\Windows'
  return {
    execPath: executable,
    platform: 'win32',
    versions: { ...process.versions, electron: '39.0.0-fixture' },
    execArgv: [],
    argv: [executable],
    env,
  }
}

function processSource(install) {
  const view = { ...install.process }
  delete view.cwd
  return `const process = Object.assign(${JSON.stringify(view)}, { cwd: () => ${JSON.stringify(install.root)} });\n`
}

// The real app.asar path is a file for identity measurement. Electron exposes
// it as a directory too; the fs proxy provides that same virtual view for the
// runtime module while every other importer keeps real node:fs.
function fsProxySource(install) {
  return [
    "import * as real from 'node:fs'",
    "import { join, sep } from 'node:path'",
    `const ASAR = ${JSON.stringify(install.asarPath)}`,
    `const UNPACKED = ${JSON.stringify(install.unpackedRoot)}`,
    'const SEP = sep',
    'const under = (path, base) => path === base || path.startsWith(base + SEP)',
    'const tail = (path, base) => path.slice(base.length).replace(/^[\\\\/]+/u, \'\')',
    'const physical = path => typeof path === \'string\' && under(path, ASAR)',
    '  ? (tail(path, ASAR) ? join(UNPACKED, tail(path, ASAR)) : UNPACKED) : path',
    'const virtual = path => typeof path === \'string\' && under(path, UNPACKED)',
    '  ? (tail(path, UNPACKED) ? join(ASAR, tail(path, UNPACKED)) : ASAR) : path',
    'const statSync = (path, ...rest) => real.statSync(physical(path), ...rest)',
    'const lstatSync = (path, ...rest) => real.lstatSync(physical(path), ...rest)',
    'const readFileSync = (path, ...rest) => real.readFileSync(physical(path), ...rest)',
    'const readdirSync = (path, ...rest) => real.readdirSync(physical(path), ...rest)',
    'const accessSync = (path, ...rest) => real.accessSync(physical(path), ...rest)',
    'const existsSync = path => real.existsSync(physical(path))',
    'const openSync = (path, ...rest) => real.openSync(physical(path), ...rest)',
    'const realpathSync = (path, ...rest) => virtual(real.realpathSync(physical(path), ...rest))',
    'realpathSync.native = (path, ...rest) => virtual(real.realpathSync.native(physical(path), ...rest))',
    'export { statSync, lstatSync, readFileSync, readdirSync, accessSync, existsSync, openSync, realpathSync }',
    'export default { statSync, lstatSync, readFileSync, readdirSync, accessSync, existsSync, openSync, realpathSync }',
    '',
  ].join('\n')
}

export function createRuntimeInstall(options = {}) {
  const parentRoot = mkdtempSync(join(realpathSync.native(tmpdir()), 'lb-runtime-'))
  const root = join(parentRoot, `lb-run-${randomBytes(16).toString('hex')}`)
  mkdirSync(root)
  const resources = join(root, 'resources')
  const asarPath = join(resources, 'app.asar')
  const unpackedRoot = join(resources, 'app.asar.unpacked')
  const packagesRoot = join(unpackedRoot, 'dsh', 'node_modules', '@deepseek-ai')
  const executable = join(root, 'DeepSeek Harness.exe')
  mkdirSync(resources)
  writeFileSync(asarPath, options.asarBytes ?? 'synthetic app.asar fixture\n', 'utf8')
  writeFileSync(executable, options.desktopBytes ?? 'synthetic desktop executable fixture\n', 'utf8')

  const defaultVersion = options.version ?? RUNTIME_VERSION
  const versions = options.versions ?? {}
  for (const id of PACKAGE_IDS) {
    const directory = join(packagesRoot, id)
    mkdirSync(directory, { recursive: true })
    writePackage(directory, id, versions[id] ?? defaultVersion)
  }
  const writeRel = (rel, content) => {
    const path = join(packagesRoot, ...rel.split('/'))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content, 'utf8')
    return path
  }
  writeRel('dsh/lib/bin.js', '// synthetic CLI entry\n')
  writeRel('dsh-llm/lib/index.js', 'export {}\n')
  writeRel('dsh-sdk-minimal/cordis.patch.yml', typeof options.patch === 'string'
    ? options.patch : defaultPatchText(options.patch))

  const processInfo = processView(root, executable)
  let cleaned = false
  const install = {
    root,
    parentRoot,
    resources,
    executable,
    asarPath,
    unpackedRoot,
    packagesRoot,
    process: processInfo,
    env: processInfo.env,
    version: defaultVersion,
    packageDir(id) {
      if (!PACKAGE_IDS.includes(id)) throw new Error(`unknown fixture package ${id}`)
      return join(packagesRoot, id)
    },
    virtualPackageDir(id) {
      if (!PACKAGE_IDS.includes(id)) throw new Error(`unknown fixture package ${id}`)
      return join(asarPath, 'dsh', 'node_modules', '@deepseek-ai', id)
    },
    virtualPath(rel = '') {
      return join(asarPath, 'dsh', 'node_modules', '@deepseek-ai', ...String(rel).split('/').filter(Boolean))
    },
    physicalPath(rel = '') {
      return join(packagesRoot, ...String(rel).split('/').filter(Boolean))
    },
    get cliBin() {
      return install.virtualPath('dsh/lib/bin.js')
    },
    get llmPath() {
      return install.virtualPath('dsh-llm/lib/index.js')
    },
    get patchPath() {
      return install.physicalPath('dsh-sdk-minimal/cordis.patch.yml')
    },
    get virtualPatchPath() {
      return install.virtualPath('dsh-sdk-minimal/cordis.patch.yml')
    },
    writeFile(rel, content) {
      return writeRel(rel, content)
    },
    readFile(rel, encoding) {
      return readFileSync(install.physicalPath(rel), encoding)
    },
    readManifest(id) {
      return JSON.parse(readFileSync(join(install.packageDir(id), 'package.json'), 'utf8'))
    },
    writeManifest(id, patch = {}) {
      const path = join(install.packageDir(id), 'package.json')
      const current = JSON.parse(readFileSync(path, 'utf8'))
      writeJson(path, { ...current, ...patch })
      return path
    },
    patchManifest(id, change) {
      const path = join(install.packageDir(id), 'package.json')
      const current = JSON.parse(readFileSync(path, 'utf8'))
      change(current)
      writeJson(path, current)
      return path
    },
    setVersion(version, ids = PACKAGE_IDS) {
      for (const id of ids) install.writeManifest(id, { version })
    },
    setCliEntry(entry = 'lib/bin.js') {
      install.writeManifest('dsh', { bin: { dsh: entry } })
    },
    setLlmEntry(entry = './lib/index.js') {
      install.writeManifest('dsh-llm', { exports: { '.': { default: entry } } })
    },
    writePatch(text) {
      mkdirSync(dirname(install.patchPath), { recursive: true })
      writeFileSync(install.patchPath, text, 'utf8')
      return install.patchPath
    },
    writeAsar(bytes) {
      writeFileSync(install.asarPath, bytes)
      return install.asarPath
    },
    writeDesktop(bytes) {
      writeFileSync(install.executable, bytes)
      return install.executable
    },
    removePackage(id) {
      rmSync(install.packageDir(id), { recursive: true, force: true })
    },
    makeForeignPackage(id, version = install.readManifest(id).version) {
      const directory = join(root, 'foreign', `foreign-${id}`)
      mkdirSync(directory, { recursive: true })
      writePackage(directory, id, version)
      return directory
    },
    junctionPackage(id, target) {
      const link = install.packageDir(id)
      rmSync(link, { recursive: true, force: true })
      symlinkSync(target, link, 'junction')
      return link
    },
    cleanup() {
      if (cleaned) return
      const parent = dirname(root)
      const canonicalTmp = realpathSync.native(tmpdir())
      if (dirname(parent) !== canonicalTmp ||
          !/lb-runtime-/u.test(parent.slice(canonicalTmp.length + 1)) ||
          !/^lb-run-[0-9a-f]{32}$/u.test(root.slice(parent.length + 1)) ||
          realpathSync.native(parent) !== parent || realpathSync.native(root) !== root) {
        throw new Error('refusing to remove non-fixture directory')
      }
      const cleanFs = cleanupFilesystem()
      for (const id of PACKAGE_IDS) {
        const link = install.packageDir(id)
        try {
          if (cleanFs.lstatSync(link).isSymbolicLink()) cleanFs.rmSync(link, { recursive: true, force: true })
        } catch {}
      }
      cleaned = true
      cleanFs.rmSync(root, { recursive: true, force: true })
      if (cleanFs.existsSync(parent)) cleanFs.rmdirSync(parent)
    },
  }
  return install
}

export function baselineRuntimeSource(ref = BASELINE_COMMIT) {
  try {
    return execFileSync('git', ['show', `${ref}:lib/team/research-native-sdk-runtime.js`], {
      cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch {
    throw new Error(`cannot read baseline runtime source from git ${ref}`)
  }
}

export async function loadRuntime({ install, source, tag = 'runtime' } = {}) {
  if (!install || typeof install.root !== 'string') throw new Error('missing fixture install')
  const code = source ?? readFileSync(runtimePath, 'utf8')
  const targetUrl = `${RUNTIME_URL}?${encodeURIComponent(tag)}-${randomBytes(8).toString('hex')}`
  const proxyUrl = `data:text/javascript;base64,${Buffer.from(fsProxySource(install)).toString('base64')}`
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === targetUrl && specifier === 'node:fs') {
        return { shortCircuit: true, url: proxyUrl }
      }
      return next(specifier, context)
    },
    load(url, context, next) {
      if (url === targetUrl) {
        return { format: 'module', source: processSource(install) + code, shortCircuit: true }
      }
      return next(url, context)
    },
  })
  try {
    return await import(targetUrl)
  } finally {
    hooks.deregister()
  }
}

export async function loadBaselineRuntime(install) {
  return loadRuntime({ install, source: baselineRuntimeSource(), tag: 'baseline' })
}

export async function loadApproval({ approvals = [] } = {}) {
  const source = readFileSync(approvalPath, 'utf8')
  const declaration = /const approvals = Object\.freeze\(\[[\s\S]*?\]\)/gu
  if ([...source.matchAll(declaration)].length !== 1) {
    throw new Error('approval fixture declaration not found exactly once')
  }
  const patched = source.replace(declaration, `const approvals = Object.freeze(${JSON.stringify(approvals)})`)
  const targetUrl = `${APPROVAL_URL}?fixture-${randomBytes(8).toString('hex')}`
  const hooks = registerHooks({
    load(url, context, next) {
      if (url === targetUrl) return { format: 'module', source: patched, shortCircuit: true }
      return next(url, context)
    },
  })
  try {
    return await import(targetUrl)
  } finally {
    hooks.deregister()
  }
}
