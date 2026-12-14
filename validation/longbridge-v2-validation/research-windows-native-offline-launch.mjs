import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdtempSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNativeResearchWorker } from '../longbridge-trader/lib/team/research-native-worker.js'
import { bindResearchWindowsHostPipe } from '../longbridge-trader/lib/team/research-windows-host-pipe.js'
import { assertOfflineInstall, offlineConfig } from './research-native-offline-launch.mjs'

const local = name => fileURLToPath(new URL(name, import.meta.url))

// Validation only: compile the fixture in a temporary directory. Neither the
// ordinary DSH home nor any production executable/profile is built or updated.
export function createOfflineWindowsWorker(install) {
  assert.equal(process.platform, 'win32', '--windows-route requires Windows')
  assertOfflineInstall(install)
  const systemRoot = process.env.SystemRoot
  assert(systemRoot)
  const runtime = realpathSync.native(process.execPath)
  const compiler = join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const build = realpathSync.native(mkdtempSync(join(tmpdir(), 'lb-windows-native-fixture-')))
  const executable = join(build, 'research-windows-native-sdk-fixture.exe')
  const root = join(build, 'homes') // Fixed relative to the supervisor's build cwd.
  const broker = local('./research-windows-native-sdk-broker-fixture.mjs')
  const env = { SystemRoot: systemRoot, HOME: build, USERPROFILE: build, TEMP: build, TMP: build }
  const options = { cwd: build, env, windowsHide: true, timeout: 10_000 }
  const active = new Map()
  function teardown() {
    // A cancelled or failed invocation need not prove that its Job emptied.
    // Never recursively recover an unverified run home, even in this fixture.
    try { rmdirSync(root) } catch (error) {
      if (error.code === 'ENOTEMPTY') {
        console.warn(`Windows SDK fixture retained its nonempty private root: ${root}`)
        return
      }
      if (error.code !== 'ENOENT') throw error
    }
    try { unlinkSync(executable) } catch (error) { if (error.code !== 'ENOENT') throw error }
    try { rmdirSync(build) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  try {
    const sources = ['Job', 'Wire', 'Supervisor', 'Home'].map(name => local(`../longbridge-trader/lib/team/ResearchWindows${name}.cs`))
    const result = spawnSync(compiler, ['/nologo', '/noconfig', '/utf8output', '/target:exe', '/warnaserror',
      `/r:${join(dirname(compiler), 'System.dll')}`, `/r:${join(dirname(compiler), 'System.Core.dll')}`, `/out:${executable}`,
      ...sources, local('./ResearchWindowsNativeSdkFixture.cs')], options)
    assert.ifError(result.error)
    assert.equal(result.status, 0, String(result.stdout) + String(result.stderr))
    const provision = spawnSync(executable, ['provision'], options)
    assert.ifError(provision.error)
    assert.equal(provision.status, 0, `private-root provisioning failed: ${provision.stderr}`)
  } catch (error) {
    try { teardown() } catch (cleanup) { throw new AggregateError([error, cleanup], 'Windows SDK fixture setup and teardown failed') }
    throw error
  }

  const worker = createNativeResearchWorker({ timeoutMs: 22_000, launch(context) {
    const id = randomUUID()
    const started = performance.now()
    let readyAt = null
    // The Host binds the planned cwd without creating it. Only the supervisor
    // creates and pins it using the production private-home primitive.
    const cwd = join(root, `lb-run-${id.replaceAll('-', '')}`)
    const supervisor = spawn(executable, [runtime, broker, install, id], {
      cwd: build, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    })
    supervisor.on('error', () => {}) // Failed spawns also emit close.
    const released = new Promise((resolve, reject) => {
      supervisor.once('close', code => {
        if (code !== 0 && readyAt === null) console.warn('Offline Windows fixture stopped before ready', { code, elapsedMs: Math.round(performance.now() - started) })
        try {
          if (code === 0) assert.throws(() => lstatSync(cwd), { code: 'ENOENT' },
            'supervisor did not release the SDK home before clean exit')
          resolve()
        } catch (error) { reject(error) }
        finally { active.delete(supervisor) }
      })
    })
    active.set(supervisor, released)
    void released.catch(() => {})
    try {
      const pipe = bindResearchWindowsHostPipe({ supervisor, cwd, context, config: offlineConfig })
      void pipe.ready.then(ok => { if (ok) readyAt = Math.round(performance.now()-started) })
      return { ...pipe, closed: Promise.all([pipe.closed, released]).then(([exit]) => exit) }
    } catch (error) {
      supervisor.kill()
      throw error
    }
  } })
  return { worker, async close() {
    // Only this fixture's own supervisor handles; killing the outside process
    // also closes the last Job handle if a failed run is still shutting down.
    for (const supervisor of active.keys()) supervisor.kill()
    await Promise.allSettled(active.values())
    teardown()
  } }
}
