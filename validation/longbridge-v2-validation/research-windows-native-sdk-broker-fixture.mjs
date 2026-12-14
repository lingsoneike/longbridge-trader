import assert from 'node:assert/strict'
import { basename } from 'node:path'
import { relayResearchWindowsSdk } from '../longbridge-trader/lib/team/research-windows-sdk-broker.js'
import { assertOfflineInstall, spawnOfflineSdk } from './research-native-offline-launch.mjs'

try {
  const cwd = process.cwd()
  assert.equal(process.platform, 'win32')
  assert.equal(process.argv.length, 3)
  assert.match(basename(cwd), /^lb-run-[0-9a-f]{32}$/)
  assert.equal(process.env.DSH_HOME, cwd)
  const install = process.argv[2]
  assertOfflineInstall(install)
  // openSdk runs inside the assigned broker and inherits its Windows Job.
  // The real SDK's separate IPC channel carries the one-use bootstrap.
  await relayResearchWindowsSdk(process.stdin, process.stdout, () => spawnOfflineSdk(install, cwd))
} catch {
  process.stderr.write('RESEARCH_WINDOWS_NATIVE_BROKER_FIXTURE\n')
  process.exitCode = 1
}
