import { fileURLToPath } from 'node:url'
import { setupResearchNativeSdk } from './research-native-sdk-setup.js'

export const name = 'longbridge-isolated-research-entry'
export const inject = ['llm', 'tools']

// Not a Desktop plugin or generic SDK profile. Only the release sidecar can
// load this entry, in the one-use SDK process launched over private Node IPC.
export function apply(ctx) {
  const sidecar = fileURLToPath(new URL('./research-native-sdk.patch.yml', import.meta.url))
  if (process.argv[5] !== sidecar) throw new Error('RESEARCH_NATIVE_SDK_SETUP')
  return setupResearchNativeSdk(ctx)
}
