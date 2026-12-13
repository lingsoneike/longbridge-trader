import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { validateResearchModelConfig } from './research-model-transport.js'
import { createNativeResearchWorker } from './research-native-worker.js'
import { bindResearchWindowsHostPipe } from './research-windows-host-pipe.js'
import { resolveResearchCli } from './research-native-sdk-runtime.js'

const denied = () => new Error('RESEARCH_WINDOWS_LAUNCH')

// For composition by trusted Host code only; never accept a user/Agent URL,
// hash, path, or credential from an RPC. The digest must be held separately
// from the staged installation; both installation parents must be trusted.
export function createWindowsResearchWorker({ executable, sha256, endpoint, model, readModelConfig }) {
  if (process.platform !== 'win32' || !process.versions.electron || typeof executable !== 'string' ||
      basename(executable) !== 'ResearchWindows.exe' || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(sha256) ||
      typeof endpoint !== 'string' || typeof model !== 'string' || typeof readModelConfig !== 'function') throw denied()
  const stage = dirname(executable)
  function verify() {
    resolveResearchCli()
    const stat = lstatSync(executable)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024 || realpathSync.native(executable) !== executable ||
        createHash('sha256').update(readFileSync(executable)).digest('hex') !== sha256) throw denied()
  }
  verify()
  return createNativeResearchWorker({ launch(context) {
    const config = validateResearchModelConfig(readModelConfig())
    if (config.endpoint !== endpoint || config.model !== model) throw denied()
    verify()
    const id = randomUUID()
    const cwd = join(stage, 'homes', `lb-run-${id.replaceAll('-', '')}`)
    const supervisor = spawn(executable, [id], { cwd: stage, env: { SystemRoot: process.env.SystemRoot },
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    try {
      const pipe = bindResearchWindowsHostPipe({ supervisor, cwd, context, config })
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
