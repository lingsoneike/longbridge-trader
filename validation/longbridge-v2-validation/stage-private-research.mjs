// Offline Desktop provisioning only. Never installs credentials, updates a plan,
// opens the ledger, starts a worker, or changes an existing release.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildResearchWindows, researchWindowsAssets } from '../longbridge-trader/scripts/build-research-windows.mjs'
import { resolveResearchCli } from '../longbridge-trader/lib/team/research-native-sdk-runtime.js'
import { checkResearchRelease } from '../longbridge-trader/lib/team/research-release.js'

const action = process.argv[2]
assert.equal(process.argv.length, 3)
assert(['--self-test', '--first-install', '--new-release'].includes(action))
resolveResearchCli()
const team = fileURLToPath(new URL('../longbridge-trader/lib/team/', import.meta.url))
const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'lb-stage-')))
const system = process.env.SystemRoot
const framework = join(system, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
const source = join(base, 'Root.cs'), helper = join(base, 'Root.exe')
const local = join(homedir(), 'AppData', 'Local')
const test = action === '--self-test'
if (!test) assert.equal(realpathSync.native(local), local)
const root = join(test ? base : local, 'LongbridgeResearch')
function run(file, args) {
  const result = spawnSync(file, args, { cwd: base, windowsHide: true, timeout: 15000,
    env: { SystemRoot: system, TEMP: base, TMP: base } })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  return result.status
}
const digest = file => {
  const info = lstatSync(file)
  assert(info.isFile() && info.nlink === 1 && realpathSync.native(file) === file)
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}
writeFileSync(source, `using System;
using Longbridge.IsolatedResearch;
class Root {
  static int Main(string[] args) {
    try {
      if (args[0] == "create") ResearchWindowsHome.CreatePrivateRoot(args[1]);
      else if (args[0] != "verify") return 2;
      using (var probe = ResearchWindowsHome.CreateRun(args[1], Guid.NewGuid())) probe.Complete();
      return 0;
    } catch { return 3; }
  }
}`, { flag: 'wx' })
assert.equal(run(join(framework, 'csc.exe'), ['/noconfig', '/nologo', '/target:exe', '/warnaserror',
  `/r:${join(framework, 'System.dll')}`, `/r:${join(framework, 'System.Core.dll')}`, `/out:${helper}`,
  source, join(team, 'ResearchWindowsHome.cs')]), 0)
if (test) assert.equal(run(helper, ['verify', root]), 3)
assert.equal(run(helper, [action === '--new-release' ? 'verify' : 'create', root]), 0, 'private deployment root rejected')
if (test) {
  assert.equal(run(helper, ['create', root]), 3)
  assert.equal(run(helper, ['verify', root]), 0)
  assert.equal(run(helper, ['verify', base]), 3)
  assert.deepEqual(readdirSync(root), [])
}
const release = randomUUID().replaceAll('-', '')
const stage = join(root, release)
const { executable, sha256 } = buildResearchWindows(stage)
assert.equal(sha256, digest(executable))
for (const name of researchWindowsAssets) assert.equal(digest(join(stage, name)), digest(join(team, name)))
assert.equal(run(helper, ['verify', join(stage, 'homes')]), 0)
assert.deepEqual(readdirSync(join(stage, 'homes')), [])
assert.equal(run(executable, ['not-a-slot']), 2)
assert.deepEqual(readdirSync(join(stage, 'homes')), [])
checkResearchRelease({ executable, sha256 })
for (const file of [source, helper]) unlinkSync(file)
if (test) {
  for (const name of [...researchWindowsAssets, 'package.json', 'ResearchWindows.exe']) unlinkSync(join(stage, name))
  for (const dir of [join(stage, 'homes'), stage, root]) rmdirSync(dir)
}
rmdirSync(base)
console.log(test ? 'PASS: private parent provisioning, no adoption of public/duplicate roots, pinned build, empty run homes' : JSON.stringify({ release, sha256 }))
