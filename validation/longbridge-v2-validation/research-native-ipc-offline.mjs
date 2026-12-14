import assert from 'node:assert/strict'
import { acceptResearchBootstrap } from './longbridge-trader/lib/team/research-native-bootstrap.js'
import { bindOfflineNative } from './research-native-adapter-offline.mjs'

export const name = 'longbridge-research-native-ipc-offline'
export const inject = ['llm', 'tools']

export async function apply(ctx) {
  await acceptResearchBootstrap(process, (context, config) => {
    assert(!Object.values(process.env).some(value => value.includes(config.apiKey)))
    assert(!process.argv.some(arg => arg.includes(config.apiKey)))
    assert.deepEqual(ctx.tools.getAll(), [])
    bindOfflineNative(ctx, context, config)
  })
}
