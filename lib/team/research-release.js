import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { measureResearchRuntime, researchWindowsAssets } from './research-runtime-identity.js'
import { isResearchRuntimeApproved } from './research-runtime-approval.js'

// The installer and the Host must agree about the entire isolated JS runtime.
export { researchWindowsAssets }
export const researchPackage = '{"private":true,"type":"module"}\n'
const deny = () => { throw Object.assign(new Error('RESEARCH_RELEASE_UNAVAILABLE'), { code:'RESEARCH_RELEASE_UNAVAILABLE' }) }

function installed(file) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024 || realpathSync.native(file) !== file) deny()
  return readFileSync(file)
}

// Read-only consistency check, not a replacement for the signed-off digest,
// the supervisor's embedded pins, private ACLs or final process checks. Never
// inspect, adopt, remove or resume an ambiguous previous run.
export function checkReleaseFiles({ executable, sha256 }) {
  try {
    if (basename(executable) !== 'ResearchWindows.exe' || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256) ||
        createHash('sha256').update(installed(executable)).digest('hex') !== sha256) deny()
    const stage = dirname(executable), homes = join(stage, 'homes')
    const names = new Set([...researchWindowsAssets, 'ResearchWindows.exe', 'package.json', 'homes'])
    for (const name of readdirSync(stage)) if (!names.delete(name)) deny()
    if (names.size) deny()
    if (!lstatSync(homes).isDirectory() || realpathSync.native(homes) !== homes || readdirSync(homes).length) deny()
    if (!installed(join(stage, 'package.json')).equals(Buffer.from(researchPackage))) deny()
    for (const name of researchWindowsAssets) {
      if (!installed(join(stage, name)).equals(readFileSync(new URL(name, import.meta.url)))) deny()
    }
  } catch { deny() }
}

// No caller-supplied approval data or self-test receipt is trusted. A pin is
// bound to one exact staged build, and cannot be reconstructed from a DTO.
const pins = new WeakMap()
// The directory acquires a private run during launch. Pin the immutable
// contents, not the directory's mtime or the preflight empty-homes condition.
function stageStamp(executable) {
  return [executable, ...['package.json', ...researchWindowsAssets].map(name => join(dirname(executable), name))]
    .map(file => {
      const s = lstatSync(file, { bigint:true })
      if (!s.isFile() || s.nlink !== 1n || !s.ino) deny()
      return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
    }).join('|')
}

export function assertResearchPin(pin, { executable, sha256 }) {
  const original = pins.get(pin)
  if (!original || original.executable !== executable || original.sha256 !== sha256) {
    pins.delete(pin)
    deny()
  }
  pin.assertCurrent()
}

export async function inspectResearchApproval() {
  try {
    const { identity } = await measureResearchRuntime()
    return isResearchRuntimeApproved(identity) ? 'approved' : 'unverified'
  } catch { return 'failed' }
}

export async function checkResearchRelease(scope, previous) {
  try {
    if (previous !== undefined) {
      assertResearchPin(previous, scope)
      checkReleaseFiles(scope)
      return previous
    }
    const { executable, sha256 } = scope
    checkReleaseFiles({ executable, sha256 })
    const stamp = stageStamp(executable)
    const measurement = await measureResearchRuntime()
    if (scope.executable !== executable || scope.sha256 !== sha256 || !isResearchRuntimeApproved(measurement.identity)) deny()
    checkReleaseFiles({ executable, sha256 })
    const pin = Object.freeze({ identity:measurement.identity, assertCurrent() {
      if (!pins.has(pin)) deny()
      try {
        measurement.assertCurrent()
        if (stageStamp(executable) !== stamp) deny()
      } catch { pins.delete(pin); deny() }
    } })
    pins.set(pin, { executable, sha256 })
    pin.assertCurrent()
    return pin
  } catch { pins.delete(previous); deny() }
}
