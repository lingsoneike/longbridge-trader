import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { validateResearchModelConfig } from './research-model-transport.js'
import { createNativeResearchWorker } from './research-native-worker.js'
import { bindResearchWindowsHostPipe } from './research-windows-host-pipe.js'
import { resolveResearchCli } from './research-native-sdk-runtime.js'
import { assertResearchPin, checkReleaseFiles } from './research-release.js'

const denied = () => new Error('RESEARCH_WINDOWS_LAUNCH')

// For composition by trusted Host code only; never accept a user/Agent URL,
// hash, path, or credential from an RPC. The digest must be held separately
// from the staged installation; both installation parents must be trusted.
export function createWindowsResearchWorker({ executable, sha256, endpoint, model, readModelConfig, runtimePin, ensureCurrent }) {
  if (process.platform !== 'win32' || !process.versions.electron || typeof executable !== 'string' ||
      basename(executable) !== 'ResearchWindows.exe' || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256) ||
      typeof endpoint !== 'string' || typeof model !== 'string' || typeof readModelConfig !== 'function' ||
      typeof ensureCurrent !== 'function') throw denied()
  const stage = dirname(executable)
  function checkpoint() {
    assertResearchPin(runtimePin, { executable, sha256 })
    ensureCurrent()
  }
  function verify() {
    checkpoint()
    resolveResearchCli()
    checkReleaseFiles({ executable, sha256 })
  }
  checkpoint()
  return createNativeResearchWorker({ launch(context) {
    checkpoint()
    const config = validateResearchModelConfig(readModelConfig())
    if (config.endpoint !== endpoint || config.model !== model) throw denied()
    verify()
    const id = randomUUID()
    const cwd = join(stage, 'homes', `lb-run-${id.replaceAll('-', '')}`)
    const supervisor = spawn(executable, [id], { cwd: stage, env: { SystemRoot: process.env.SystemRoot },
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    try {
      const pipe = bindResearchWindowsHostPipe({ supervisor, cwd, context, config,
        identity:runtimePin.identity, ensureCurrent:checkpoint })
      const closed = pipe.closed.then(exit => {
        if (exit.code === 0 && exit.signal === null) {
          try { lstatSync(cwd) } catch (error) { if (error.code === 'ENOENT') return exit }
        }
        return { code: null, signal: exit.signal }
      })
      return Object.freeze({ ...pipe, closed })
    } catch {
      supervisor.kill()
      throw denied()
    }
  } })
}
