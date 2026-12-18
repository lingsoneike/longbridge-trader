import { fileURLToPath } from 'node:url'
import { bindResearchNativeAdapter, emptyResearchInventory, researchNativeRoute } from './research-native-adapter.js'
import { acceptResearchBootstrap } from './research-native-bootstrap.js'
import { createResearchModelTransport } from './research-model-transport.js'
import { assertResearchRuntime, isResearchAbsolutePath, resolveResearchCli } from './research-native-sdk-runtime.js'
import { measureResearchRuntime } from './research-runtime-identity.js'

const denied = () => Object.assign(new Error('RESEARCH_NATIVE_SDK_SETUP'), { code: 'RESEARCH_NATIVE_SDK_SETUP' })
const expectedPatchPath = fileURLToPath(new URL('./research-native-sdk.patch.yml', import.meta.url))
const hasRequiredCapabilities = ctx => typeof ctx?.on === 'function' && typeof ctx?.effect === 'function' &&
  typeof ctx?.tools?.getAll === 'function' && typeof ctx?.tools?.guard === 'function' &&
  typeof ctx?.llm?.listProviders === 'function' && typeof ctx?.llm?.registerAdapter === 'function'

export function verifyResearchSdkChild(runtimeArgv, {
  runtime = process, assertRuntime = assertResearchRuntime, resolveCli = resolveResearchCli,
} = {}) {
  try {
    const cwd = assertRuntime()
    if (!runtime?.env || typeof runtime.cwd !== 'function' || runtime.cwd() !== cwd || !Array.isArray(runtime.execArgv) || runtime.execArgv.length !== 0 ||
        !isResearchAbsolutePath(runtime.execPath) || !Array.isArray(runtimeArgv) || runtimeArgv.length !== 6 ||
        runtimeArgv[0] !== runtime.execPath || runtimeArgv[2] !== '--profile' ||
        runtimeArgv[3] !== 'sdk-minimal' || runtimeArgv[4] !== '--patch' ||
        !isResearchAbsolutePath(runtimeArgv[1]) || runtimeArgv[5] !== expectedPatchPath ||
        runtime.env.ELECTRON_RUN_AS_NODE !== '1' || !isResearchAbsolutePath(runtime.env.SystemRoot)) throw denied()
    const cli = resolveCli(runtimeArgv[1])
    if (cli.cliBin !== runtimeArgv[1] || typeof cli.llmEntry !== 'string') throw denied()
    return cli.llmEntry
  } catch { throw denied() }
}

// Only for the dedicated SDK child's Cordis loader. The caller/launcher still
// owns binary/artifact provenance, directory ACLs, the Job, and endpoint policy.
// The release entry never passes a substitute fetch or reads these from Config.
export async function setupResearchNativeSdk(ctx, { channel = process, runtimeArgv = process.argv, fetchImpl } = {}) {
  let assertCurrent = () => { throw denied() }, isAgentLoopRequest
  try {
    await acceptResearchBootstrap(channel,
      async () => {
        try {
          if (!hasRequiredCapabilities(ctx)) throw denied()
          const requested = await import(verifyResearchSdkChild(runtimeArgv))
          isAgentLoopRequest = requested.isAgentLoopRequest
          if (typeof isAgentLoopRequest !== 'function') throw denied()
          const measured = await measureResearchRuntime()
          assertCurrent = () => { try { measured.assertCurrent() } catch { throw denied() } }
          const initial = ctx.llm.listProviders()
          if (!Array.isArray(initial) || initial.length !== 0 || !emptyResearchInventory(ctx.tools)) throw denied()
          assertCurrent()
          return measured.identity
        } catch { throw denied() }
      },
      (context, config) => {
        if (!hasRequiredCapabilities(ctx)) throw denied()
        assertCurrent()
        const initial = ctx.llm.listProviders()
        if (!Array.isArray(initial) || initial.length !== 0 || !emptyResearchInventory(ctx.tools)) throw denied()
        const transport = createResearchModelTransport(config, { fetchImpl })
        bindResearchNativeAdapter(ctx, { context, transport,
          isNativeRequest: request => isAgentLoopRequest(request) && request.purpose === undefined && Object.isFrozen(request),
        })
        const providers = ctx.llm.listProviders()
        if (!Array.isArray(providers) || providers.length !== 1 || providers[0].id !== researchNativeRoute.provider ||
            !emptyResearchInventory(ctx.tools)) throw denied()
        assertCurrent()
      })
  } catch { throw denied() }
}
