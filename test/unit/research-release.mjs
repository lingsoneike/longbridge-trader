import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { checkReleaseFiles, researchPackage, researchWindowsAssets } from '../../lib/team/research-release.js'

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
