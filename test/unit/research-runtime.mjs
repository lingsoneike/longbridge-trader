import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import {
  APPROVAL_URL, BASELINE_VERSION, PACKAGE_IDS, PATCH_TARGETS, RUNTIME_VERSION,
  createRuntimeInstall, defaultPatchText, loadApproval, loadBaselineRuntime, loadRuntime,
} from './_runtime-install.mjs'

const REJECTED = { message: 'RESEARCH_NATIVE_SDK_RUNTIME' }
const versions = ['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.3', '0.3.0-rc.4']
const digest = text => createHash('sha256').update(text).digest('hex')
const identity = (version, label, adapter = 'sdk-v1') => ({
  version,
  adapter,
  desktopSha256: digest(`desktop:${label}`),
  asarSha256: digest(`asar:${label}`),
  assetsSha256: digest(`assets:${label}`),
})

async function withInstall(options, run) {
  const install = createRuntimeInstall(options)
  try {
    return await run(install)
  } finally {
    install.cleanup()
    if (existsSync(install.parentRoot)) throw new Error('fixture cleanup left temporary files behind')
  }
}

function assertUnavailable(runtime, reason) {
  assert.deepEqual(runtime.inspectResearchRuntime(), { version: null, adapter: null, reason })
  assert.throws(() => runtime.resolveResearchCli(), REJECTED)
}

const baselineMode = process.argv.includes('--baseline')

test('1.1 optional baseline probe: rc.4 should resolve with sdk-v1 on pre-change code', {
  skip: baselineMode ? false : 'optional pre-change red probe; run with --baseline',
}, async () => {
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    const manifests = PACKAGE_IDS.map(id => install.readManifest(id))
    assert.deepEqual(manifests.map(manifest => manifest.version), Array(PACKAGE_IDS.length).fill(RUNTIME_VERSION))
    assert.equal(install.readManifest('dsh').bin.dsh, 'lib/bin.js')
    assert.equal(install.readManifest('dsh-llm').exports['.'].default, './lib/index.js')
    const patchLines = install.readFile('dsh-sdk-minimal/cordis.patch.yml', 'utf8')
      .split(/\r?\n/u).filter(line => /^\s*-\s+id\s*:/u.test(line))
    assert.equal(patchLines.length, PATCH_TARGETS.length)

    const baseline = await loadBaselineRuntime(install)
    assert.equal(typeof baseline.resolveResearchCli, 'function')
    assert.equal(baseline.resolveResearchCli().version, RUNTIME_VERSION)
    assert.equal(baseline.resolveResearchCli().adapter, 'sdk-v1')
  })
})

test('1.1 rc.4 resolves the versioned adapter and keeps candidate paths pinned', async () => {
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    const runtime = await loadRuntime({ install })
    const resolved = runtime.resolveResearchCli()
    assert.deepEqual(resolved, {
      version: '0.3.0-rc.4',
      adapter: 'sdk-v1',
      cliBin: install.cliBin,
      llmEntry: pathToFileURL(install.llmPath).href,
    })
    assert(Object.isFrozen(resolved))
    assert.equal(runtime.resolveResearchCli(install.cliBin).cliBin, install.cliBin)
    assert.throws(() => runtime.resolveResearchCli(install.virtualPath('dsh/lib/other.js')), REJECTED)

    const inspected = runtime.inspectResearchRuntime()
    assert.deepEqual(inspected, { version: '0.3.0-rc.4', adapter: 'sdk-v1', reason: 'matched' })
    assert(Object.isFrozen(inspected))
  })
})

for (const version of versions) {
  test(`1.2 embedded candidate ${version} selects shared adapter sdk-v1`, async () => {
    await withInstall({ version }, async install => {
      const runtime = await loadRuntime({ install })
      assert.equal(runtime.resolveResearchCli().version, version)
      assert.equal(runtime.resolveResearchCli().adapter, 'sdk-v1')
      assert.deepEqual(runtime.inspectResearchRuntime(), { version, adapter: 'sdk-v1', reason: 'matched' })
    })
  })
}

for (const id of PACKAGE_IDS) {
  test(`1.2 a single mixed component is rejected: ${id}`, async () => {
    await withInstall({ version: RUNTIME_VERSION, versions: { [id]: BASELINE_VERSION } }, async install => {
      const runtime = await loadRuntime({ install })
      assertUnavailable(runtime, 'component-mismatch')
    })
  })
}

test('1.2 every missing component is unavailable', async () => {
  for (const id of PACKAGE_IDS) {
    await withInstall({ version: RUNTIME_VERSION }, async install => {
      install.removePackage(id)
      const runtime = await loadRuntime({ install })
      assertUnavailable(runtime, 'unavailable')
    })
  }
})

test('1.2 changed CLI and LLM entries are rejected before files are read', async () => {
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    install.setCliEntry('lib/other.js')
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'component-mismatch')
  })
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    install.setLlmEntry('./lib/other.js')
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'component-mismatch')
  })
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    install.writeManifest('dsh', { bin: { dsh: './lib/bin.js' } })
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'component-mismatch')
  })
})

test('1.2 missing entry files are unavailable', async () => {
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    rmSync(install.physicalPath('dsh/lib/bin.js'))
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'unavailable')
  })
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    rmSync(install.physicalPath('dsh-llm/lib/index.js'))
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'unavailable')
  })
})

test('1.2 wrong patch targets are rejected', async () => {
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    const missing = PATCH_TARGETS.slice(1)
    install.writePatch(defaultPatchText(missing))
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'component-mismatch')
  })
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    install.writePatch(`${PATCH_TARGETS.map(id => `- id: ${id}`).join('\n')}\n- id: ${PATCH_TARGETS[0]}\n`)
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'component-mismatch')
  })
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    install.writePatch(defaultPatchText(PATCH_TARGETS.map(id => (id === 'tool-fs' ? 'tool-fs-typo' : id))))
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'component-mismatch')
  })
})

test('1.2 additional non-target service objects are allowed alongside the 14 constrained targets', async () => {
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    install.writePatch(defaultPatchText([...PATCH_TARGETS, 'sdk-app-startup', 'sdk-jsonrpc-server', 'session']))
    const runtime = await loadRuntime({ install })
    assert.deepEqual(runtime.inspectResearchRuntime(), { version: '0.3.0-rc.4', adapter: 'sdk-v1', reason: 'matched' })
    assert.equal(runtime.resolveResearchCli().adapter, 'sdk-v1')
  })
})

test('1.2 missing patch file and malformed manifest are unavailable', async () => {
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    install.writeFile('dsh-sdk-minimal/cordis.patch.yml', '')
    rmSync(install.patchPath)
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'unavailable')
  })
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    install.writeFile('dsh-tools/package.json', '{not-json')
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'unavailable')
  })
})

test('1.2 a component with the wrong package name is rejected', async () => {
  for (const id of PACKAGE_IDS) {
    await withInstall({ version: RUNTIME_VERSION }, async install => {
      install.writeManifest(id, { name: `@untrusted/${id}` })
      const runtime = await loadRuntime({ install })
      assertUnavailable(runtime, 'component-mismatch')
    })
  }
})

test('1.2 overwriting one installation with another approved version selects anew on restart', async () => {
  await withInstall({ version: '0.3.0-rc.1' }, async install => {
    const first = await loadRuntime({ install, tag: 'first-version' })
    assert.deepEqual(first.inspectResearchRuntime(), { version: '0.3.0-rc.1', adapter: 'sdk-v1', reason: 'matched' })
    assert.equal(first.resolveResearchCli().version, '0.3.0-rc.1')

    install.setVersion(RUNTIME_VERSION)
    const second = await loadRuntime({ install, tag: 'second-version' })
    assert.deepEqual(second.inspectResearchRuntime(), { version: '0.3.0-rc.4', adapter: 'sdk-v1', reason: 'matched' })
    assert.equal(second.resolveResearchCli().version, RUNTIME_VERSION)
  })
})

test('1.2 directory replacement through a junction is rejected', async () => {
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    const foreign = install.makeForeignPackage('dsh-tools', RUNTIME_VERSION)
    install.junctionPackage('dsh-tools', foreign)
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'component-mismatch')
  })
})

test('1.2 a non-Desktop executable beside the same tree is unavailable', async () => {
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    install.process.execPath = join(install.root, 'node.exe')
    writeFileSync(install.process.execPath, 'synthetic node executable fixture\n')
    install.process.argv = [install.process.execPath]
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'unavailable')
    assert.throws(() => runtime.assertResearchRuntime(), REJECTED)
  })
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    delete install.process.versions.electron
    const runtime = await loadRuntime({ install })
    assertUnavailable(runtime, 'unavailable')
    assert.throws(() => runtime.assertResearchRuntime(), REJECTED)
  })
})
test('1.2 the launched fixture satisfies the runtime environment guard', async () => {
  await withInstall({ version: RUNTIME_VERSION }, async install => {
    const runtime = await loadRuntime({ install })
    assert.equal(runtime.assertResearchRuntime(), install.root)
    assert.deepEqual(runtime.researchSdkEnvironment(install.root), {
      DSH_HOME: install.root,
      HOME: install.root,
      USERPROFILE: install.root,
      APPDATA: install.root,
      LOCALAPPDATA: install.root,
      TEMP: install.root,
      TMP: install.root,
      TMPDIR: install.root,
      SystemRoot: install.env.SystemRoot,
      ELECTRON_RUN_AS_NODE: '1',
    })
  })
})

test('1.2 fixture cleanup removes only its generated temporary tree', async () => {
  const install = createRuntimeInstall({ version: RUNTIME_VERSION })
  const { root, parentRoot } = install
  assert.equal(existsSync(root), true)
  install.cleanup()
  assert.equal(existsSync(root), false)
  assert.equal(existsSync(parentRoot), false)
  install.cleanup()
})

test('1.2 unknown versions and suffixes are not matched or configured away', async () => {
  for (const version of ['0.3.0-rc.5', '0.3.0-rc.4-beta', '0.3.0-rc.4+build.1', '0.3.0', '1.0.0']) {
    await withInstall({ version }, async install => {
      install.process.env.DSH_RUNTIME_VERSION = '0.3.0-rc.4'
      install.process.env.RESEARCH_RUNTIME_VERSION = '0.3.0-rc.4'
      const runtime = await loadRuntime({ install })
      assertUnavailable(runtime, 'unknown-version')
    })
  }
})

test('1.2 approval table uses only a unique exact identity in production code', async () => {
  const production = await import(APPROVAL_URL)
  assert.equal(typeof production.isResearchRuntimeApproved, 'function')
  assert.equal('registerHooks' in production, false)
  assert.equal('approvals' in production, false)
  const candidate = identity('0.3.0-rc.4', 'production')
  assert.equal(production.isResearchRuntimeApproved(candidate), false)

  const rows = [identity('0.3.0-rc.1', 'a'), identity('0.3.0-rc.4', 'b')]
  const approval = await loadApproval({ approvals: rows })
  assert.equal(approval.isResearchRuntimeApproved(rows[0]), true)
  assert.equal(approval.isResearchRuntimeApproved(rows[1]), true)
  assert.equal(approval.isResearchRuntimeApproved({ ...rows[0], version: '0.3.0-rc.2' }), false)
  assert.equal(approval.isResearchRuntimeApproved({ ...rows[0], adapter: 'sdk-v2' }), false)
  for (const key of ['desktopSha256', 'asarSha256', 'assetsSha256']) {
    assert.equal(approval.isResearchRuntimeApproved({ ...rows[0], [key]: digest('changed') }), false)
    assert.equal(approval.isResearchRuntimeApproved({ ...rows[0], [key]: rows[0][key].toUpperCase() }), false)
    assert.equal(approval.isResearchRuntimeApproved({ ...rows[0], [key]: ` ${rows[0][key]}` }), false)
  }
  assert.equal(approval.isResearchRuntimeApproved({ ...rows[0], extra: true }), false)
  assert.equal(approval.isResearchRuntimeApproved(null), false)
  assert.equal(approval.isResearchRuntimeApproved([]), false)
  assert.equal(approval.isResearchRuntimeApproved(rows[0].version), false)

  const duplicate = await loadApproval({ approvals: [rows[0], rows[0]] })
  assert.equal(duplicate.isResearchRuntimeApproved(rows[0]), false)

  for (const broken of [
    [rows[0], null],
    [rows[0], { ...rows[1], adapter: 'sdk-v2' }],
    [rows[0], { ...rows[1], extra: true }],
    [rows[0], { ...rows[1], desktopSha256: 'not-a-digest' }],
    [rows[0], 'not-an-object'],
    'not-an-array',
  ]) {
    const malformed = await loadApproval({ approvals: broken })
    assert.equal(malformed.isResearchRuntimeApproved(rows[0]), false)
  }
})

test('1.2 candidate matching and Host approval remain separate layers', async () => {
  await withInstall({ version: '0.3.0-rc.2' }, async install => {
    const runtime = await loadRuntime({ install })
    assert.deepEqual(runtime.inspectResearchRuntime(), { version: '0.3.0-rc.2', adapter: 'sdk-v1', reason: 'matched' })
    const unapproved = identity('0.3.0-rc.2', 'unapproved')
    const approval = await loadApproval({ approvals: [identity('0.3.0-rc.1', 'old'), identity('0.3.0-rc.4', 'new')] })
    assert.equal(approval.isResearchRuntimeApproved(unapproved), false)
  })
})
