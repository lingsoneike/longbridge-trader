// No discovery, startup, key access, plan changes, repair or network I/O.
import { homedir } from 'node:os'
import { join } from 'node:path'

const [release, sha256] = process.argv.slice(2)
if (process.argv.length !== 4 || !/^[0-9a-f]{32}$/u.test(release) || !/^[0-9a-f]{64}$/u.test(sha256)) {
  console.error('Expected a release ID and independently recorded SHA256 only.')
  process.exitCode = 2
} else {
  try {
    const { checkResearchRelease, researchWindowsAssets } = await import('../lib/team/research-release.js')
    const executable = join(homedir(), 'AppData', 'Local', 'LongbridgeResearch', release, 'ResearchWindows.exe')
    await checkResearchRelease({ executable, sha256 })
    console.log(`PASS: installed runtime, executable digest, package, ${researchWindowsAssets.length} assets and empty run directory. No worker started.`)
  } catch {
    console.error('RESEARCH_RELEASE_UNAVAILABLE: check Desktop, build and prior runs. No worker started.')
    process.exitCode = 1
  }
}
