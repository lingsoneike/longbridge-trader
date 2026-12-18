import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { pathToFileURL } from 'node:url'

const aliases = ['DSH_HOME', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR']
const denied = () => new Error('RESEARCH_NATIVE_SDK_RUNTIME')
export const isResearchAbsolutePath = value => typeof value === 'string' && isAbsolute(value) && normalize(value) === value

// Candidate descriptions are code, not configuration. Adding a version or
// changing its contract requires a new build; the Host approval table decides
// which of these already-embedded combinations may actually run.
const CANDIDATES = Object.freeze([
  Object.freeze({ version: '0.3.0-rc.1', adapter: 'sdk-v1' }),
  Object.freeze({ version: '0.3.0-rc.2', adapter: 'sdk-v1' }),
  Object.freeze({ version: '0.3.0-rc.3', adapter: 'sdk-v1' }),
  Object.freeze({ version: '0.3.0-rc.4', adapter: 'sdk-v1' }),
])
const candidateVersions = new Set()
let candidatesValid = true
for (const candidate of CANDIDATES) {
  if (candidateVersions.has(candidate.version)) candidatesValid = false
  candidateVersions.add(candidate.version)
}
const PACKAGES = Object.freeze({
  dsh: '@deepseek-ai/dsh',
  'dsh-llm': '@deepseek-ai/dsh-llm',
  'dsh-sdk-minimal': '@deepseek-ai/dsh-sdk-minimal',
  'dsh-agent-loop': '@deepseek-ai/dsh-agent-loop',
  'dsh-tools': '@deepseek-ai/dsh-tools',
  'dsh-sdk-jsonrpc-server': '@deepseek-ai/dsh-sdk-jsonrpc-server',
})
const PATCH_TARGETS = Object.freeze([
  'deepseek-llm-api-extensions', 'session-log-deepseek', 'plugin-package-inventory-deepseek',
  'llm-deepseek', 'tool-fs', 'deepseek-auth', 'terminal-bash', 'terminal-pwsh',
  'persistent-bash', 'persistent-pwsh', 'mcp-resources', 'llm-retry', 'compaction-basic',
  'image-offload',
])

const fault = reason => {
  const error = new Error('RESEARCH_RUNTIME_INSPECTION')
  error.reason = reason
  throw error
}

// The same filesystem view is used in Electron's app.asar and in a staged
// fixture. A link/junction or a path that resolves somewhere else is not the
// part of this exact installation.
function checkedPath(path, kind) {
  let stat
  try { stat = lstatSync(path) } catch { fault('unavailable') }
  if (stat.isSymbolicLink() || (kind === 'directory' ? !stat.isDirectory() : !stat.isFile())) {
    fault('component-mismatch')
  }
  let real
  try { real = realpathSync.native(path) } catch { fault('unavailable') }
  if (real !== path) fault('component-mismatch')
}

function readCheckedText(path) {
  checkedPath(path, 'file')
  try { return readFileSync(path, 'utf8') } catch { fault('unavailable') }
}

function manifestAt(directory) {
  checkedPath(directory, 'directory')
  const manifestPath = join(directory, 'package.json')
  checkedPath(manifestPath, 'file')
  let text
  try { text = readFileSync(manifestPath, 'utf8') } catch { fault('unavailable') }
  let manifest
  try { manifest = JSON.parse(text) } catch { fault('unavailable') }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) fault('unavailable')
  return manifest
}

function patchTargetsMatch(text) {
  const counts = Object.create(null)
  for (const id of PATCH_TARGETS) counts[id] = 0
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*-\s+id\s*:\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*(?:#.*)?$/u.exec(line)
    if (!match) continue
    const id = match[1] ?? match[2] ?? match[3]
    if (id in counts) counts[id] += 1
  }
  return PATCH_TARGETS.every(id => counts[id] === 1)
}

function inspectCandidate() {
  if (!candidatesValid) fault('component-mismatch')
  const executable = process.execPath
  if (process.platform !== 'win32' || !process.versions.electron ||
      !isResearchAbsolutePath(executable) || basename(executable) !== 'DeepSeek Harness.exe') fault('unavailable')
  const root = join(dirname(executable), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai')
  checkedPath(root, 'directory')

  const manifests = {}
  for (const [shortName, expectedName] of Object.entries(PACKAGES)) {
    const directory = join(root, shortName)
    const manifest = manifestAt(directory)
    if (manifest.name !== expectedName || typeof manifest.version !== 'string' || !manifest.version) {
      fault('component-mismatch')
    }
    manifests[shortName] = manifest
  }

  const version = manifests.dsh.version
  if (!Object.values(manifests).every(manifest => manifest.version === version)) fault('component-mismatch')
  const candidate = CANDIDATES.find(entry => entry.version === version)
  if (!candidate) fault('unknown-version')
  const adapter = candidate.adapter

  const cliRoot = join(root, 'dsh')
  const llmRoot = join(root, 'dsh-llm')
  const cliBin = join(cliRoot, 'lib', 'bin.js')
  const llmPath = join(llmRoot, 'lib', 'index.js')
  if (manifests.dsh.bin?.dsh !== 'lib/bin.js' ||
      manifests['dsh-llm'].exports?.['.']?.default !== './lib/index.js') {
    fault('component-mismatch')
  }
  checkedPath(cliBin, 'file')
  checkedPath(llmPath, 'file')

  const minimalRoot = join(root, 'dsh-sdk-minimal')
  const patch = readCheckedText(join(minimalRoot, 'cordis.patch.yml'))
  if (!patchTargetsMatch(patch)) fault('component-mismatch')

  return {
    version,
    adapter,
    cliBin,
    llmEntry: pathToFileURL(llmPath).href,
  }
}

function inspect() {
  try {
    return { ok: true, value: inspectCandidate() }
  } catch (error) {
    const reason = error && error.reason
    return {
      ok: false,
      reason: reason === 'unknown-version' || reason === 'component-mismatch' ? reason : 'unavailable',
    }
  }
}

export function assertResearchRuntime() {
  const cwd = process.cwd()
  if (process.platform !== 'win32' || !process.versions.electron || process.execArgv.length !== 0 ||
      !isResearchAbsolutePath(process.execPath) || basename(process.execPath) !== 'DeepSeek Harness.exe' ||
      !isResearchAbsolutePath(cwd) || !/^lb-run-[0-9a-f]{32}$/u.test(basename(cwd)) ||
      aliases.some(key => process.env[key] !== cwd)) throw denied()
  return cwd
}

// Resolve from the pinned CLI launch path, never the deployment profile,
// mutable package search paths, or the credential capsule. The supervisor
// must bind this anchor to the trusted Desktop installation before launch.
export function resolveResearchCli(cliBin) {
  const found = inspect()
  if (!found.ok || (cliBin !== undefined && cliBin !== found.value.cliBin)) throw denied()
  const { version, adapter, cliBin: expected, llmEntry } = found.value
  return Object.freeze({ version, adapter, cliBin: expected, llmEntry })
}

// Read-only, synchronous diagnosis of the statically embedded candidates.
// Unmatched installations expose neither manifests nor arbitrary version text.
export function inspectResearchRuntime() {
  const found = inspect()
  if (!found.ok) return Object.freeze({ version: null, adapter: null, reason: found.reason })
  return Object.freeze({ version: found.value.version, adapter: found.value.adapter, reason: 'matched' })
}

export function researchSdkEnvironment(cwd) {
  if (assertResearchRuntime() !== cwd) throw denied()
  const systemRoot = process.env.SystemRoot
  if (!isResearchAbsolutePath(systemRoot)) throw denied()
  return { ...Object.fromEntries(aliases.map(key => [key, cwd])), SystemRoot: systemRoot, ELECTRON_RUN_AS_NODE: '1' }
}
