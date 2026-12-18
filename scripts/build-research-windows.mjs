// Deployment-time only. Run under the trusted packaged Desktop's Electron in
// Node mode. Caller chooses a NEW leaf under a trusted user-private parent,
// retains the returned binary digest separately and never adopts a partial build.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveResearchCli } from '../lib/team/research-native-sdk-runtime.js'
import { researchPackage, researchWindowsAssets } from '../lib/team/research-release.js'

const team = fileURLToPath(new URL('../lib/team/', import.meta.url))
export const researchWindowsSources = Object.freeze(['Job', 'Wire', 'Home', 'Supervisor', 'Entry'].map(part => `ResearchWindows${part}.cs`))
export { researchWindowsAssets }
const hash = (value, encoding) => createHash('sha256').update(value).digest(encoding)
const reject = () => { throw new Error('RESEARCH_WINDOWS_BUILD') }

export function buildResearchWindows(stage) {
  if (process.platform !== 'win32' || !process.versions.electron || basename(process.execPath) !== 'DeepSeek Harness.exe' ||
      typeof stage !== 'string' || resolve(stage) !== stage || /[,\r\n]/u.test(stage) || !/^[\w.-]+$/u.test(basename(stage)) ||
      basename(stage).endsWith('.') || stage.length > 160 || realpathSync.native(dirname(stage)) !== dirname(stage)) reject()
  resolveResearchCli()
  const system = process.env.SystemRoot
  const compiler = join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const exe = join(stage, 'ResearchWindows.exe')
  const resource = join(stage, 'launch-plan.txt')
  const options = { cwd: stage, env: { SystemRoot: system, TEMP: stage, TMP: stage }, windowsHide: true, timeout: 15000 }
  // v2 records only the Desktop executable and archive paths. Their content
  // digests are measured at run time against the Host challenge, never embedded
  // here, so one staged build is not bound to a single runtime version.
  const desktop = process.execPath
  const archive = join(dirname(desktop), 'resources', 'app.asar')
  const plan = ['longbridge-windows-v2', exe, desktop, archive]
  mkdirSync(stage)
  if (realpathSync.native(stage) !== stage) reject()
  function add(name, bytes) {
    writeFileSync(join(stage, name), bytes, { flag: 'wx' })
    plan.push(`${name}|${hash(bytes, 'base64')}`)
  }
  add('package.json', researchPackage)
  for (const name of researchWindowsAssets) {
    const source = join(team, name)
    if (!lstatSync(source).isFile()) reject()
    add(name, readFileSync(source))
  }
  writeFileSync(resource, plan.join('\n'), { flag: 'wx' })
  const result = spawnSync(compiler, ['/nologo', '/noconfig', '/utf8output', '/target:exe', '/warnaserror', '/optimize+',
    `/r:${join(dirname(compiler), 'System.dll')}`, `/r:${join(dirname(compiler), 'System.Core.dll')}`,
    `/out:${exe}`, `/resource:${resource},ResearchLaunchPlan`, ...researchWindowsSources.map(name => join(team, name))], options)
  if (result.status !== 0 || result.error) throw new Error(`RESEARCH_WINDOWS_COMPILE: ${String(result.stdout).slice(0, 1000)}`)
  unlinkSync(resource)
  const sha256 = hash(readFileSync(exe), 'hex')
  const provision = spawnSync(exe, ['provision'], options)
  if (provision.status !== 0 || provision.error) reject()
  return Object.freeze({ executable: exe, sha256 })
}
