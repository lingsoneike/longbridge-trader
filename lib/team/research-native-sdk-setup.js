import { extname } from 'node:path'
import { bindResearchNativeAdapter, emptyResearchInventory, researchNativeRoute } from './research-native-adapter.js'
import { acceptResearchBootstrap } from './research-native-bootstrap.js'
import { createResearchModelTransport } from './research-model-transport.js'
import { assertResearchRuntime, isResearchAbsolutePath, resolveResearchCli } from './research-native-sdk-runtime.js'

const denied = () => Object.assign(new Error('RESEARCH_NATIVE_SDK_SETUP'), { code: 'RESEARCH_NATIVE_SDK_SETUP' })

function verifyChild(runtimeArgv) {
  assertResearchRuntime()
  if (!Array.isArray(runtimeArgv) || runtimeArgv.length !== 6 || runtimeArgv[2] !== '--profile' ||
      runtimeArgv[3] !== 'sdk-minimal' || runtimeArgv[4] !== '--patch' ||
      !isResearchAbsolutePath(runtimeArgv[1]) || !isResearchAbsolutePath(runtimeArgv[5]) || extname(runtimeArgv[5]) !== '.yml') throw denied()
  return resolveResearchCli(runtimeArgv[1]).llmEntry
}

// Only for the dedicated SDK child's Cordis loader. The caller/launcher still
// owns binary/artifact provenance, directory ACLs, the Job, and endpoint policy.
// The release entry never passes a substitute fetch or reads these from Config.
export async function setupResearchNativeSdk(ctx, { channel = process, runtimeArgv = process.argv, fetchImpl } = {}) {
  try {
    const { isAgentLoopRequest } = await import(verifyChild(runtimeArgv))
    if (typeof isAgentLoopRequest !== 'function') throw denied()
    await acceptResearchBootstrap(channel, (context, config) => {
      const initial = ctx.llm.listProviders()
      if (!Array.isArray(initial) || initial.length !== 0 || !emptyResearchInventory(ctx.tools)) throw denied()
      const transport = createResearchModelTransport(config, { fetchImpl })
      bindResearchNativeAdapter(ctx, { context, transport,
        isNativeRequest: request => isAgentLoopRequest(request) && request.purpose === undefined && Object.isFrozen(request),
      })
      const providers = ctx.llm.listProviders()
      if (!Array.isArray(providers) || providers.length !== 1 || providers[0].id !== researchNativeRoute.provider ||
          !emptyResearchInventory(ctx.tools)) throw denied()
    })
  } catch { throw denied() }
}
