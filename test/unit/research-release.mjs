import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { registerHooks } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { assertResearchPin, checkReleaseFiles, checkResearchRelease, researchPackage, researchWindowsAssets } from '../../lib/team/research-release.js'

function fixture(t) {
  const parent = realpathSync.native(tmpdir())
  const dir = mkdtempSync(join(parent, 'lb-release-check-'))
  t.after(() => {
    assert.equal(realpathSync.native(dir),dir)
    assert.equal(dirname(dir),parent)
    assert(basename(dir).startsWith('lb-release-check-'))
    rmSync(dir,{recursive:true})
  })
  const executable = join(dir,'ResearchWindows.exe')
  const marker = 'not an executable; offline test only'
  writeFileSync(executable,marker,{flag:'wx'})
  mkdirSync(join(dir,'homes'))
  writeFileSync(join(dir,'package.json'),researchPackage,{flag:'wx'})
  for(const name of researchWindowsAssets) copyFileSync(new URL('../../lib/team/'+name,import.meta.url),join(dir,name))
  const sha256 = createHash('sha256').update(marker).digest('hex')
  return {dir,scope:{executable,sha256}}
}

const denied = { code:'RESEARCH_RELEASE_UNAVAILABLE', message:'RESEARCH_RELEASE_UNAVAILABLE' }
test('the digest alone is insufficient: compare every staged asset without executing it', t => {
  const {dir,scope} = fixture(t)
  checkReleaseFiles(scope)
  assert.throws(()=>checkReleaseFiles({...scope,sha256:'0'.repeat(64)}),denied)
  assert.throws(()=>checkReleaseFiles({...scope,executable:join(dir,'missing','ResearchWindows.exe')}),denied)
  for(const name of ['package.json',...researchWindowsAssets]) {
    const path = join(dir,name), source = readFileSync(path)
    writeFileSync(path,'old-release-private')
    assert.throws(()=>checkReleaseFiles(scope),denied)
    assert.equal(readFileSync(path,'utf8'),'old-release-private')
    writeFileSync(path,source)
  }
  checkReleaseFiles(scope)
  linkSync(join(dir,'research-model-transport.js'),join(dir,'alias'))
  assert.throws(()=>checkReleaseFiles(scope),denied)
})

test('an unconfirmed home stays untouched and blocks a fresh tape run',t=>{
  const {dir,scope} = fixture(t)
  const prior = join(dir,'homes','unconfirmed')
  writeFileSync(prior,'private',{flag:'wx'})
  assert.throws(()=>checkReleaseFiles(scope),denied)
  assert.equal(readFileSync(prior,'utf8'),'private')
})

test('an extra file, legacy set or invented approval never grants launch authority', async t => {
  const {dir,scope} = fixture(t)
  const fake = Object.freeze({ identity:{}, assertCurrent() { assert.fail('untrusted callback') } })
  assert.throws(() => assertResearchPin(fake, scope), denied)
  await assert.rejects(checkResearchRelease(scope, fake), denied)
  const extra = join(dir,'local-approval.json')
  writeFileSync(extra, '{}', {flag:'wx'})
  assert.throws(() => checkReleaseFiles(scope), denied)
  assert.equal(readFileSync(extra, 'utf8'), '{}')
  const legacy = fixture(t)
  const name = join(legacy.dir,'research-runtime-identity.js')
  assert.equal(realpathSync.native(name), name)
  rmSync(name)
  assert.throws(() => checkReleaseFiles(legacy.scope), denied)
})

test('approved pin is scoped, non-transferable and sticky during an active private run', async t => {
  const {dir,scope} = fixture(t)
  const entry = new URL('../../lib/team/research-release.js?pin-test',import.meta.url)
  // Mock only the desktop measurement + admission boundary, not the file
  // checker or pin. No test artifact can be launched by the real Host.
  const hook = registerHooks({ resolve(name,context,next) {
    if (context.parentURL === entry.href) {
      const identity = new URL('./research-runtime-identity.js',entry).href
      const source = name === './research-runtime-identity.js' ?
        `export {researchWindowsAssets} from ${JSON.stringify(identity)};
         export async function measureResearchRuntime(){return {identity:Object.freeze({fixture:true}),assertCurrent(){}}}` :
        name === './research-runtime-approval.js' ? `export const isResearchRuntimeApproved = value => value.fixture === true` : null
      if (source) return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)}
    }
    return next(name,context)
  } })
  const api = await import(entry).finally(() => hook.deregister())
  const pin = await api.checkResearchRelease(scope)
  assert(Object.isFrozen(pin))
  assert.equal(await api.checkResearchRelease(scope,pin),pin)
  assert.throws(() => assertResearchPin(pin,scope),denied)
  assert.throws(() => api.assertResearchPin({...pin},scope),denied)
  const other = fixture(t)
  assert.throws(() => api.assertResearchPin(pin,other.scope),denied)
  assert.throws(pin.assertCurrent,denied)
  const fresh = await api.checkResearchRelease(scope)
  const run = join(dir,'homes','active')
  mkdirSync(run)
  assert.throws(() => checkReleaseFiles(scope),denied)
  api.assertResearchPin(fresh,scope)
  const asset = join(dir,'research-native-sdk-entry.js'), before = readFileSync(asset)
  writeFileSync(asset,'changed')
  assert.throws(fresh.assertCurrent,denied)
  writeFileSync(asset,before)
  assert.throws(fresh.assertCurrent,denied)
  assert.equal(realpathSync.native(run),run)
})
