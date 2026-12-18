import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveResearchCli } from './research-native-sdk-runtime.js'

// Shared by the Host and the two independently loaded processes. The Host-only
// approval table must never become part of the material it approves.
export const researchWindowsAssets = Object.freeze([
  'research-windows-broker-entry.js', 'research-windows-sdk-broker.js', 'research-windows-wire.js',
  'research-native-sdk.patch.yml', 'research-native-sdk-entry.js', 'research-native-sdk-setup.js',
  'research-native-sdk-runtime.js', 'research-native-bootstrap.js', 'research-native-adapter.js',
  'research-model-transport.js', 'research-runtime-identity.js',
])
const fail = () => { throw new Error('RESEARCH_RUNTIME_IDENTITY') }
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const options = { bigint:true }

export function researchIdentityDigest({ version, adapter, desktopSha256, asarSha256, assetsSha256 }) {
  if (typeof version !== 'string' || !version || typeof adapter !== 'string' || !adapter ||
      ![desktopSha256, asarSha256, assetsSha256].every(s => typeof s === 'string' && /^[a-f0-9]{64}$/u.test(s))) fail()
  return createHash('sha256').update(JSON.stringify([
    'longbridge-runtime-v2', version, adapter, desktopSha256, asarSha256, assetsSha256,
  ])).digest()
}

function stamp(stat) {
  if (!stat.isFile() || stat.nlink !== 1n || stat.size <= 0n || !stat.ino) fail()
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

async function measureFile(fs, path, expected) {
  const file = await fs.promises.open(path, 'r')
  try {
    if (stamp(await file.stat(options)) !== expected) fail()
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let length = 0
    for (;;) {
      const { bytesRead } = await file.read(buffer)
      if (!bytesRead) break
      length += bytesRead
      hash.update(buffer.subarray(0, bytesRead))
    }
    const after = await file.stat(options)
    if (stamp(after) !== expected || BigInt(length) !== after.size) fail()
    return hash.digest('hex')
  } finally { await file.close() }
}

// Do not switch process.noAsar: that would change resolution for other plugins.
// Only the small contract files are read synchronously. The file stamps are an
// early drift signal, not a substitute for the supervisor's locked byte hashes.
export async function measureResearchRuntime() {
  try {
    if (process.platform !== 'win32' || !process.versions.electron || basename(process.execPath) !== 'DeepSeek Harness.exe') fail()
    const fs = createRequire(import.meta.url)('original-fs')
    const desktop = process.execPath, archive = join(dirname(desktop), 'resources', 'app.asar')
    const files = new Map()
    function track(path) {
      const stat = fs.lstatSync(path, options)
      if (fs.realpathSync.native(path) !== path) fail()
      files.set(path, stamp(stat))
      return stat
    }
    track(desktop)
    track(archive)
    const { version, adapter } = resolveResearchCli()
    const assets = researchWindowsAssets.map(name => {
      const path = fileURLToPath(new URL(name, import.meta.url))
      if (track(path).size > 1024n * 1024n) fail()
      return [name, sha(fs.readFileSync(path))]
    })
    const desktopSha256 = await measureFile(fs, desktop, files.get(desktop))
    const asarSha256 = await measureFile(fs, archive, files.get(archive))
    const identity = Object.freeze({ version, adapter, desktopSha256, asarSha256, assetsSha256:sha(JSON.stringify(assets)) })
    let invalid = false
    function assertCurrent() {
      if (invalid) fail()
      try {
        if (process.execPath !== desktop) fail()
        for (const [path, value] of files) if (stamp(fs.lstatSync(path, options)) !== value) fail()
      } catch { invalid = true; fail() }
    }
    assertCurrent()
    return Object.freeze({ identity, assertCurrent })
  } catch { fail() }
}
