import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { researchNativeRoles, researchNativeRoute } from './research-native-adapter.js'
import { assertResearchRuntime, researchSdkEnvironment, resolveResearchCli } from './research-native-sdk-runtime.js'
import { measureResearchRuntime } from './research-runtime-identity.js'
import { relayResearchWindowsSdk } from './research-windows-sdk-broker.js'

// The sole broker executable in the one-use Job. Do not accept any arguments,
// search for plugins, or pass through the supervisor's environment. The second
// RPC check is independent of the Host worker's transcript validation.
async function run() {
  const cwd = assertResearchRuntime()
  if (process.argv.length !== 2 || process.argv[1] !== fileURLToPath(import.meta.url) || process.connected) throw Error()
  const { cliBin } = resolveResearchCli()
  const patch = fileURLToPath(new URL('./research-native-sdk.patch.yml', import.meta.url))
  const env = researchSdkEnvironment(cwd)
  const measurement = await measureResearchRuntime()
  const expected = [['initialize', { cwd, ...researchNativeRoute }]]
  for (const { sessionId, prompt } of [researchNativeRoles.reader, researchNativeRoles.reviewer]) {
    expected.push(['session/prompt', { sessionId, contentBlocks: [{ type: 'text', text: prompt }] }], ['session/wait', { sessionId }])
  }
  const requests = expected.map(([method, params], index) =>
    Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: index + 1, method, params }) + '\n'))
  await relayResearchWindowsSdk(process.stdin, process.stdout, () => {
    if (readdirSync(cwd).length !== 0) throw Error()
    return spawn(process.execPath, [cliBin, '--profile', 'sdk-minimal', '--patch', patch], {
      cwd, env, stdio: ['pipe', 'pipe', 'ignore', 'ipc'], windowsHide: true,
    })
  }, body => requests.shift()?.equals(body) === true, measurement)
}

try { await run() } catch {
  // Close even if an SDK control stream is still blocked. The external owner
  // terminates the Job and withholds Clean. Never log a wire value or credential.
  process.exit(3)
}
