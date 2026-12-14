import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNativeResearchWorker } from './longbridge-trader/lib/team/research-native-worker.js'
import { sendResearchBootstrap } from './longbridge-trader/lib/team/research-native-bootstrap.js'

export const offlineConfig = Object.freeze({ endpoint: 'https://no-network.invalid/v1/chat/completions',
  model: 'offline-model', apiKey: 'offline-only-no-secret', timeoutMs: 2000 })

export function assertOfflineInstall(install) {
  assert(isAbsolute(install ?? ''), 'Expected installed CLI path')
  const cli = JSON.parse(readFileSync(join(install, 'package.json'), 'utf8'))
  assert.deepEqual([cli.name, cli.version, cli.bin?.dsh], ['@deepseek-ai/dsh', '0.3.0-rc.1', 'lib/bin.js'])
}

// Both fixtures use this exact SDK process, fresh home, and fetch-substitute patch.
export function spawnOfflineSdk(install, cwd) {
  const overlay = name => fileURLToPath(new URL(name, import.meta.url))
  const env = { DSH_HOME: cwd, HOME: cwd, USERPROFILE: cwd, TEMP: cwd, TMP: cwd, TMPDIR: cwd,
    APPDATA: cwd, LOCALAPPDATA: cwd, ELECTRON_RUN_AS_NODE: '1', LB_RESEARCH_OFFLINE_INSTALL: install }
  if (process.platform === 'win32') { assert(process.env.SystemRoot); env.SystemRoot = process.env.SystemRoot }
  return spawn(process.execPath, [join(install, 'lib/bin.js'), '--profile', 'sdk-minimal',
    '--patch', overlay('./isolated-team.patch.yml'), '--patch', overlay('./research-native-ipc-offline.patch.yml')], {
    cwd, env, stdio: ['pipe', 'pipe', 'ignore', 'ipc'], windowsHide: true,
  })
}

// Test launcher only: no credential, internet, writable Desktop profile, or
// advertised ACL guarantee. The child SDK loads a fetch substitute exclusively.
export function createOfflineNativeWorker(install) {
  assertOfflineInstall(install)
  return createNativeResearchWorker({ timeoutMs: 22_000, launch(context) {
    const cwd = mkdtempSync(join(tmpdir(), 'lb-native-adapter-test-'))
    let child
    try { child = spawnOfflineSdk(install, cwd) } catch (error) {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 })
      throw error
    }
    const closed = new Promise((resolve, reject) => {
      child.on('error', () => child.stdout.destroy())
      child.once('close', (code, signal) => {
        try {
          rmSync(cwd, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 })
          resolve({ code, signal })
        } catch (error) { reject(error) }
      })
    })
    const ready = sendResearchBootstrap(child, context, offlineConfig)
    return { cwd, input: child.stdin, output: child.stdout, ready, closed, stop: () => child.kill() }
  } })
}
