// Read-only, bounded diagnosis. This entry never starts a worker, reads
// credentials, contacts the network, or trusts caller-supplied approval data.
import { homedir } from 'node:os'
import { join } from 'node:path'

const USAGE = 'Expected no arguments or a release ID and independently recorded SHA256 pair only.'
const VERSIONS = new Set(['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4'])
const RUNTIME_REASONS = new Set(['unknown-version', 'component-mismatch', 'unavailable'])
const args = process.argv.slice(2)
const release = args.length === 2 && /^[0-9a-f]{32}$/u.test(args[0]) && /^[a-f0-9]{64}$/u.test(args[1])
  ? { id: args[0], sha256: args[1] }
  : null

if (args.length !== 0 && release === null) {
  console.error(USAGE)
  process.exitCode = 2
} else {
  try {
    const { inspectResearchRuntime } = await import('../lib/team/research-native-sdk-runtime.js')
    const { checkReleaseFiles, inspectResearchApproval } = await import('../lib/team/research-release.js')

    let runtime = { version: null, adapter: null, reason: 'unavailable' }
    try {
      const found = inspectResearchRuntime()
      if (found?.reason === 'matched' && VERSIONS.has(found.version) && found.adapter === 'sdk-v1') {
        runtime = { version: found.version, adapter: 'sdk-v1', reason: 'matched' }
      } else if (found && RUNTIME_REASONS.has(found.reason)) {
        runtime = { version: null, adapter: null, reason: found.reason }
      }
    } catch {}

    let releaseStatus = { requested: false, status: 'not-run', reason: 'not-requested' }
    if (release) {
      let passed = false
      try {
        const executable = join(homedir(), 'AppData', 'Local', 'LongbridgeResearch', release.id, 'ResearchWindows.exe')
        checkReleaseFiles({ executable, sha256: release.sha256 })
        passed = true
      } catch {}
      releaseStatus = { requested: true, status: passed ? 'passed' : 'failed', reason: passed ? 'matched' : 'release-mismatch' }
    }

    let validation = { status: 'not-run' }
    if (runtime.reason === 'matched') {
      try {
        const approval = await inspectResearchApproval()
        validation = { status: approval === 'approved' || approval === 'unverified' || approval === 'failed' ? approval : 'failed' }
      } catch {
        validation = { status: 'failed' }
      }
    }

    console.log(JSON.stringify({ schemaVersion: 1, runtime, release: releaseStatus, validation }))
    const ok = runtime.reason === 'matched' && releaseStatus.status !== 'failed' && validation.status !== 'failed'
    process.exitCode = ok ? 0 : 1
  } catch {
    console.error('RESEARCH_RUNTIME_DIAGNOSIS_UNAVAILABLE: diagnostic dependencies could not be loaded. No worker started.')
    process.exitCode = 1
  }
}
