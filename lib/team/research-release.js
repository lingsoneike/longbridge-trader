import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { resolveResearchCli } from './research-native-sdk-runtime.js'

// The installer and the Host must agree about the entire isolated JS runtime.
export const researchWindowsAssets = Object.freeze([
  'research-windows-broker-entry.js', 'research-windows-sdk-broker.js', 'research-windows-wire.js',
  'research-native-sdk.patch.yml', 'research-native-sdk-entry.js', 'research-native-sdk-setup.js',
  'research-native-sdk-runtime.js', 'research-native-bootstrap.js', 'research-native-adapter.js', 'research-model-transport.js',
])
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
    if (!lstatSync(homes).isDirectory() || realpathSync.native(homes) !== homes || readdirSync(homes).length) deny()
    if (!installed(join(stage, 'package.json')).equals(Buffer.from(researchPackage))) deny()
    for (const name of researchWindowsAssets) {
      if (!installed(join(stage, name)).equals(readFileSync(new URL(name, import.meta.url)))) deny()
    }
  } catch { deny() }
}

export function checkResearchRelease(scope) {
  try {
    if (process.platform !== 'win32' || !process.versions.electron || basename(process.execPath) !== 'DeepSeek Harness.exe') deny()
    resolveResearchCli()
    checkReleaseFiles(scope)
  } catch { deny() }
}
