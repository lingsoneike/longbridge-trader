import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import { researchIdentityDigest, researchWindowsAssets } from '../../lib/team/research-runtime-identity.js'
import { isResearchRuntimeApproved } from '../../lib/team/research-runtime-approval.js'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const rejected = {message:'RESEARCH_RUNTIME_IDENTITY'}
test('reviewed rc.4 binds production bytes; nearby builds and the offline entry are not approved', () => {
  const assets = researchWindowsAssets.map(name => [name,hash(readFileSync(new URL('../../lib/team/'+name,import.meta.url)))])
  const reviewed = { version:'0.3.0-rc.4', adapter:'sdk-v1',
    desktopSha256:'4223910850626b0d523d61d3196ff5404fe232597e6bc29e1e44fca19ce0f96e',
    asarSha256:'715c9f5238f0a22f374506f3c529efb6f5085119703e8a7acc47e1982f58f80e',
    assetsSha256:hash(JSON.stringify(assets)) }
  assert.equal(isResearchRuntimeApproved(reviewed),true)
  for (const field of ['desktopSha256','asarSha256','assetsSha256']) {
    assert.equal(isResearchRuntimeApproved({...reviewed,[field]:hash(reviewed[field])}),false)
  }
  for (const suffix of ['-rc.1','-rc.2','-rc.3','-rc.5','']) {
    assert.equal(isResearchRuntimeApproved({...reviewed,version:`0.3.0${suffix}`}),false)
  }
  const entry = assets.find(([name]) => name === 'research-native-sdk-entry.js')
  entry[1] = hash(readFileSync(new URL('../desktop/offline-sdk-entry.mjs',import.meta.url)))
  assert.equal(isResearchRuntimeApproved({...reviewed,assetsSha256:hash(JSON.stringify(assets))}),false)
})

test('the proof binds version, adapter and all three byte digests in canonical order', () => {
  const fields = ['0.3.0-rc.4','sdk-v1','1'.repeat(64),'2'.repeat(64),'3'.repeat(64)]
  const [version, adapter, desktopSha256, asarSha256, assetsSha256] = fields
  const input = {asarSha256, desktopSha256, adapter, version, assetsSha256}
  const expected = hash(JSON.stringify(['longbridge-runtime-v2', ...fields]))
  assert.equal(researchIdentityDigest(input).toString('hex'),expected)
  for (const name of Object.keys(input)) {
    assert.notEqual(researchIdentityDigest({...input,[name]:'4'.repeat(64)}).toString('hex'),expected)
    assert.throws(() => researchIdentityDigest({...input,[name]:''}),rejected)
  }
})

// A standalone raw archive, not an Electron installation. Stub only the
// Desktop metadata reader and platform, never the byte reader or file stamps.
test('raw EXE, archive and contract bytes are bound; observed drift is terminal', async t => {
  const parent = realpathSync.native(tmpdir()), dir = mkdtempSync(join(parent,'lb-identity-'))
  t.after(() => {
    assert.equal(realpathSync.native(dir),dir)
    assert.equal(dirname(dir),parent)
    assert(basename(dir).startsWith('lb-identity-'))
    rmSync(dir,{recursive:true})
  })
  const executable = join(dir,'DeepSeek Harness.exe'), archive = join(dir,'resources','raw.archive')
  mkdirSync(dirname(archive))
  const desktop = Buffer.alloc(1048577,23), raw = Buffer.from('raw-fixture')
  writeFileSync(executable,desktop,{flag:'wx'})
  writeFileSync(archive,raw,{flag:'wx'})
  writeFileSync(join(dir,'package.json'),'{"type":"module"}',{flag:'wx'})
  const expected = researchWindowsAssets.map(name => {
    const path = join(dir,name)
    copyFileSync(new URL('../../lib/team/'+name,import.meta.url),path)
    return [name,hash(readFileSync(path))]
  })
  const entry = pathToFileURL(join(dir,'research-runtime-identity.js')).href
  const hook = registerHooks({ load(url, context, next) {
    const result = next(url,context)
    if (url === pathToFileURL(join(dir,'research-native-sdk-runtime.js')).href) {
      return {...result,source:`export const resolveResearchCli=()=>({version:'0.3.0-rc.4',adapter:'sdk-v1'})`}
    }
    if (url !== entry) return result
    return {...result,source:`const process = {platform:'win32',versions:{electron:'fixture'},execPath:${JSON.stringify(executable)}};\n` +
      String(result.source).replace("'original-fs'", "'node:fs'").replace("'app.asar'", "'raw.archive'")}
  } })
  const {measureResearchRuntime} = await import(entry).finally(() => hook.deregister())
  const pin = await measureResearchRuntime()
  assert(Object.isFrozen(pin) && Object.isFrozen(pin.identity))
  assert.deepEqual(pin.identity,{version:'0.3.0-rc.4', adapter:'sdk-v1',desktopSha256:hash(desktop),
    asarSha256:hash(raw),assetsSha256:hash(JSON.stringify(expected))})
  pin.assertCurrent()
  writeFileSync(archive,'other-bytes')
  assert.throws(pin.assertCurrent,rejected)
  writeFileSync(archive,raw)
  assert.throws(pin.assertCurrent,rejected)
  const next = await measureResearchRuntime()
  assert.deepEqual(next.identity,pin.identity)
  writeFileSync(join(dir,'research-native-sdk.patch.yml'),'substituted')
  assert.throws(next.assertCurrent,rejected)
  const changed = await measureResearchRuntime()
  assert.notEqual(changed.identity.assetsSha256,pin.identity.assetsSha256)
  linkSync(executable,join(dir,'alias'))
  assert.throws(changed.assertCurrent,rejected)
  await assert.rejects(measureResearchRuntime(),rejected)
})
