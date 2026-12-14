import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { researchWindowsAssets, researchWindowsSources } from '../longbridge-trader/scripts/build-research-windows.mjs'

// Only used by validation. Release code cannot select another entry or fetch.
export function prepareFakeResearchSource(base) {
  const source = fileURLToPath(new URL('../longbridge-trader/', import.meta.url))
  const tree = join(base, 'fixture-source')
  const team = join(tree, 'lib', 'team')
  const script = join(tree, 'scripts', 'build-research-windows.mjs')
  mkdirSync(tree)
  mkdirSync(team, { recursive: true })
  mkdirSync(dirname(script))
  writeFileSync(join(tree, 'package.json'), '{"type":"module"}', { flag: 'wx' })
  copyFileSync(join(source, 'scripts', 'build-research-windows.mjs'), script)
  // This fixture has its own matching Host source tree. A production Host
  // must refuse a substituted SDK entry, even with the fixture's actual digest.
  for (const name of [...researchWindowsAssets, ...researchWindowsSources, 'research-release.js',
    'timed-research-host.js','timed-research.js','research-stop.js','trusted-one-shot-timer.js','research-credential-worker.js',
    'research-windows-launch.js','research-windows-host-pipe.js','research-native-worker.js','research-native-proof.js']) {
    const to = join(team, name)
    if (name === 'research-native-sdk-entry.js') {
      const fixture = readFileSync(new URL('./research-native-production-fetch-fixture.mjs', import.meta.url), 'utf8')
      const rewritten = fixture.replace('../longbridge-trader/lib/team/research-native-sdk-setup.js', './research-native-sdk-setup.js')
      assert.notEqual(fixture, rewritten)
      writeFileSync(to, rewritten, { flag: 'wx' })
    } else copyFileSync(join(source, 'lib', 'team', name), to)
  }
  return { host:pathToFileURL(join(team,'timed-research-host.js')).href, builder:pathToFileURL(script).href }
}

export async function buildWithFakeModel(base, stage = join(base, 'fixture')) {
  const { builder } = prepareFakeResearchSource(base)
  return (await import(builder)).buildResearchWindows(stage)
}
