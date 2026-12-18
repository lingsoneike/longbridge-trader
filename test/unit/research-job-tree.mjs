import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { encodeResearchWireFrame, readResearchWireFrames, researchWireDirection as D,
  researchWireType as T } from '../../lib/team/research-windows-wire.js'

test('Windows Job v2: clean only after tree exit and successful cleanup', { skip: process.platform !== 'win32' }, async t => {
  const parent = realpathSync.native(tmpdir()), cwd = mkdtempSync(join(parent,'lb-job-test-'))
  t.after(() => {
    assert.equal(realpathSync.native(cwd),cwd)
    assert.equal(dirname(cwd),parent)
    assert.match(basename(cwd),/^lb-job-test-\w{6}$/u)
    rmSync(cwd,{recursive:true,maxRetries:3})
  })
  const env = { SystemRoot:process.env.SystemRoot, TEMP:cwd, TMP:cwd }
  const compiler = join(env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
  const exe = join(cwd,'job-probe.exe')
  const files = ['Job','Wire','Supervisor'].map(name => fileURLToPath(new URL(`../../lib/team/ResearchWindows${name}.cs`,import.meta.url)))
  const build = spawnSync(compiler,['/nologo','/warnaserror','/target:exe',`/out:${exe}`,...files,
    fileURLToPath(new URL('./ResearchJobProbe.cs',import.meta.url))],{cwd,env,windowsHide:true,timeout:15000})
  assert.equal(build.status,0,String(build.stdout))
  const pins = ['desktop','archive'].map(name => {
    const bytes = randomBytes(60)
    writeFileSync(join(cwd,`${name}.fixture`),bytes,{flag:'wx'})
    return createHash('sha256').update(bytes).digest()
  })
  const frame = (kind,body) => encodeResearchWireFrame(D.hostInput,kind,body)
  for (const mode of ['normal','desktop','archive','replay','cancel','tree','exit','cleanup']) {
    const child = spawn(exe,[mode],{env,cwd,windowsHide:true,timeout:8000,stdio:['pipe','pipe','ignore']})
    const closed = once(child,'close')
    const nonce = randomBytes(32), challenge = Buffer.concat([nonce,...pins])
    if (mode === 'desktop') challenge[32] ^= 1
    if (mode === 'archive') challenge[64] ^= 1
    const observed = []
    try {
      child.stdin.write(frame(T.challenge,challenge))
      for await (const {type,body} of readResearchWireFrames(D.supervisorOutput,child.stdout)) {
        observed.push(type)
        if (type === T.proof) {
          assert.deepEqual(body.subarray(0,32),nonce)
          child.stdin.write(frame(T.boot,Buffer.from([1]))) // no secret; test broker ignores the payload
        } else if (type === T.ready) {
          if (mode === 'cancel') child.stdin.end(frame(T.cancel))
          else {
            for (let n=0;n<5;++n) child.stdin.write(frame(T.request,Buffer.from([n])))
            child.stdin.end(frame(T.finish))
          }
        }
      }
      assert.deepEqual(await closed,[mode === 'normal' ? 0 : 3,null],mode)
      const expected = [T.proof,T.ready,T.output,T.end,T.clean]
      const count = ['desktop','archive','replay'].includes(mode) ? 0 : mode === 'cancel' ? 2 : mode === 'normal' ? 5 : 4
      assert.deepEqual(observed,expected.slice(0,count),mode)
      assert.equal(existsSync(join(cwd,'cleanup-'+mode)),['normal','cleanup'].includes(mode),mode)
      if (mode === 'cancel' || mode === 'tree') assert(existsSync(join(cwd,'pid-'+mode)))
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      await closed
    }
  }
})
