import { readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { pathToFileURL } from 'node:url'

const version = '0.3.0-rc.1'
const aliases = ['DSH_HOME', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR']
const denied = () => new Error('RESEARCH_NATIVE_SDK_RUNTIME')
export const isResearchAbsolutePath = value => typeof value === 'string' && isAbsolute(value) && normalize(value) === value
const manifestAt = directory => JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))

export function assertResearchRuntime() {
  const cwd = process.cwd()
  if (process.platform !== 'win32' || !process.versions.electron || process.execArgv.length !== 0 ||
      !isResearchAbsolutePath(cwd) || !/^lb-run-[0-9a-f]{32}$/u.test(basename(cwd)) ||
      aliases.some(key => process.env[key] !== cwd)) throw denied()
  return cwd
}

// Resolve from the pinned CLI launch path, never the deployment profile,
// mutable package search paths, or the credential capsule. The supervisor
// must bind this anchor to the trusted Desktop installation before launch.
export function resolveResearchCli(cliBin) {
  const cliRoot = join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh')
  const llmRoot = join(cliRoot, '..', 'dsh-llm')
  const expected = join(cliRoot, 'lib', 'bin.js')
  if (cliBin !== undefined && cliBin !== expected) throw denied()
  const cli = manifestAt(cliRoot), llm = manifestAt(llmRoot)
  for (const id of ['dsh-sdk-minimal', 'dsh-agent-loop', 'dsh-tools', 'dsh-sdk-jsonrpc-server']) {
    const pkg = manifestAt(join(cliRoot, '..', id))
    if (pkg.name !== `@deepseek-ai/${id}` || pkg.version !== version) throw denied()
  }
  if (cli.name !== '@deepseek-ai/dsh' || cli.version !== version || cli.bin?.dsh !== 'lib/bin.js' ||
      llm.name !== '@deepseek-ai/dsh-llm' || llm.version !== version || llm.exports?.['.']?.default !== './lib/index.js') throw denied()
  return Object.freeze({ cliBin: expected, llmEntry: pathToFileURL(join(llmRoot, 'lib', 'index.js')).href })
}

export function researchSdkEnvironment(cwd) {
  if (assertResearchRuntime() !== cwd) throw denied()
  const systemRoot = process.env.SystemRoot
  if (!isResearchAbsolutePath(systemRoot)) throw denied()
  return { ...Object.fromEntries(aliases.map(key => [key, cwd])), SystemRoot: systemRoot, ELECTRON_RUN_AS_NODE: '1' }
}
