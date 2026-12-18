// Offline pins/handshake evidence for the isolated-research Windows supervisor.
// Everything lives in an OS temp directory: a fake Desktop executable (a tiny
// compiled wire broker), a fake resources/app.asar, and a freshly staged release
// per scenario with the real Entry/Supervisor compiled from the live C# sources.
// No real SDK, install, network, credential, account, deployment or repository
// file is changed. Use the same raw bytes as the Win32 reader, even under
// Electron, which would otherwise attempt to mount the synthetic archive.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { researchWindowsAssets } from '../../lib/team/research-runtime-identity.js'
import { researchWireType as T, researchWireDirection as D, encodeResearchWireFrame } from '../../lib/team/research-windows-wire.js'

const team = fileURLToPath(new URL('../../lib/team/', import.meta.url))
const rawFs = createRequire(import.meta.url)(process.versions.electron ? 'original-fs' : 'node:fs')
const sha = bytes => createHash('sha256').update(bytes).digest()
const systemRoot = process.env.SystemRoot
const compiler = join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
const refDir = dirname(compiler)
const sources = ['Job', 'Wire', 'Home', 'Supervisor', 'Entry'].map(part => join(team, `ResearchWindows${part}.cs`))
const packageJson = '{"private":true,"type":"module"}\n'

// A minimal broker speaking the outer wire: Challenge -> Proof(nonce||0^32),
// Boot -> Ready, five Request -> Output, Finish -> End, then exit 0. The second
// Proof segment (identity digest) is the Host's duty; zeros are fine here.
const fakeBrokerCs = [
  'using System;',
  'using Longbridge.IsolatedResearch;',
  'static class FakeBroker {',
  '  static int Main(string[] args) {',
  '    var stdin = Console.OpenStandardInput();',
  '    var stdout = Console.OpenStandardOutput();',
  '    var reader = new ResearchWindowsWire.Reader(ResearchWindowsWire.Direction.HostInput, stdin);',
  '    var ch = reader.Read();',
  '    if (ch == null || ch.Type != ResearchWindowsWire.Kind.Challenge) return 1;',
  '    var proof = new byte[64];',
  '    Buffer.BlockCopy(ch.Body, 0, proof, 0, 32);',
  '    ResearchWindowsWire.Write(ResearchWindowsWire.Direction.BrokerOutput, stdout, new ResearchWindowsWire.Frame(ResearchWindowsWire.Kind.Proof, proof));',
  '    var boot = reader.Read();',
  '    if (boot == null || boot.Type != ResearchWindowsWire.Kind.Boot) return 1;',
  '    ResearchWindowsWire.Write(ResearchWindowsWire.Direction.BrokerOutput, stdout, new ResearchWindowsWire.Frame(ResearchWindowsWire.Kind.Ready, new byte[0]));',
  '    for (int i = 0; i < 5; i++) {',
  '      var req = reader.Read();',
  '      if (req == null || req.Type != ResearchWindowsWire.Kind.Request) return 1;',
  '      ResearchWindowsWire.Write(ResearchWindowsWire.Direction.BrokerOutput, stdout, new ResearchWindowsWire.Frame(ResearchWindowsWire.Kind.Output, new byte[] { 1 }));',
  '    }',
  '    var fin = reader.Read();',
  '    if (fin == null || fin.Type != ResearchWindowsWire.Kind.Finish) return 1;',
  '    ResearchWindowsWire.Write(ResearchWindowsWire.Direction.BrokerOutput, stdout, new ResearchWindowsWire.Frame(ResearchWindowsWire.Kind.End, new byte[0]));',
  '    return 0;',
  '  }',
  '}',
].join('\n')

function compile(out, extraSources, resource) {
  const args = ['/nologo', '/noconfig', '/utf8output', '/target:exe', '/warnaserror', '/optimize+',
    `/r:${join(refDir, 'System.dll')}`, `/r:${join(refDir, 'System.Core.dll')}`, `/out:${out}`]
  if (resource) args.push(`/resource:${resource},ResearchLaunchPlan`)
  args.push(...extraSources)
  const result = spawnSync(compiler, args, { windowsHide: true, timeout: 30000 })
  assert.ifError(result.error)
  assert.equal(result.status, 0, `compile failed: ${String(result.stdout)}\n${String(result.stderr)}`)
}

// Valid frames use the production encoder (which enforces per-kind lengths).
const frame = (type, body = Buffer.alloc(0)) => encodeResearchWireFrame(D.hostInput, type, body)
// Invalid frames (e.g. a 95-byte Challenge) must bypass the encoder, which would
// reject them before they ever reach the wire.
const rawFrame = (type, body) => {
  const header = Buffer.alloc(5)
  header[0] = type
  header.writeUInt32BE(body.length, 1)
  return Buffer.concat([header, body])
}

// Drive Entry from the Host side: write `first`; after Proof write `onProof`
// (Boot); after Ready write `onReady` (five Request + Finish). Collect every
// SupervisorOutput frame and the exit code. A timeout kills the child and yields
// a null/non-matching code, so a rejection assertion cannot pass by timeout.
function drive(exe, id, { first, onProof, onReady }) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [id], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const frames = []
    let buf = Buffer.alloc(0), sentProof = false, sentReady = false, stderr = ''
    const timer = setTimeout(() => { try { child.kill() } catch { /* already gone */ } }, 25000)
    child.stderr.on('data', d => { stderr += d })
    child.stdout.on('data', d => {
      buf = Buffer.concat([buf, d])
      while (buf.length >= 5) {
        const type = buf[0], size = buf.readUInt32BE(1)
        if (buf.length < 5 + size) break
        const body = Buffer.from(buf.subarray(5, 5 + size))
        buf = buf.subarray(5 + size)
        frames.push({ type, body })
        if (type === T.proof && onProof && !sentProof) { sentProof = true; for (const f of onProof) child.stdin.write(f) }
        if (type === T.ready && onReady && !sentReady) { sentReady = true; for (const f of onReady) child.stdin.write(f); child.stdin.end() }
      }
    })
    child.stdin.on('error', () => { /* Entry may exit before reading */ })
    child.on('error', reject)
    child.on('close', code => { clearTimeout(timer); resolve({ code, frames, stderr }) })
    if (first) child.stdin.write(first)
  })
}

const challengeBody = (nonce, exeDigest, asarDigest) => Buffer.concat([nonce, exeDigest, asarDigest])
const requestsAndFinish = () => [...Array.from({ length: 5 }, () => frame(T.request, Buffer.from('{"i":1}'))), frame(T.finish)]

// Delete only a directory we created, after confirming its real parent and name
// prefix; never swallow a cleanup failure silently.
function safeRemove(dir, expectedParent, prefix) {
  assert.equal(realpathSync.native(dir), dir)
  const realParent = realpathSync.native(dirname(dir))
  assert.equal(realParent, realpathSync.native(expectedParent), `cleanup parent mismatch for ${dir}`)
  assert.ok(basename(dir).startsWith(prefix), `cleanup name mismatch for ${dir}`)
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}

const root = mkdtempSync(join(tmpdir(), 'lb-research-pins-'))
const desktop = join(root, 'desktop')
const exePath = join(desktop, 'DeepSeek Harness.exe')
const asarDir = join(desktop, 'resources')
const asarPath = join(asarDir, 'app.asar')
let exeDigest, asarDigest

function buildDesktop() {
  mkdirSync(desktop)
  mkdirSync(asarDir)
  const brokerCs = join(root, 'FakeBroker.cs')
  writeFileSync(brokerCs, fakeBrokerCs)
  compile(exePath, [join(team, 'ResearchWindowsWire.cs'), brokerCs])
  exeDigest = sha(readFileSync(exePath))
  rawFs.writeFileSync(asarPath, randomBytes(256))
  asarDigest = sha(rawFs.readFileSync(asarPath))
}

// Each scenario gets an isolated stage (its own homes) and a fresh guid.
function buildStage({ header = 'longbridge-windows-v2', provision = true } = {}) {
  const stage = mkdtempSync(join(root, 'stage-'))
  const stageExe = join(stage, 'ResearchWindows.exe')
  const packageBytes = Buffer.from(packageJson)
  writeFileSync(join(stage, 'package.json'), packageBytes)
  const plan = [header, stageExe, exePath, asarPath, `package.json|${sha(packageBytes).toString('base64')}`]
  for (const name of researchWindowsAssets) {
    const bytes = readFileSync(join(team, name))
    writeFileSync(join(stage, name), bytes)
    plan.push(`${name}|${sha(bytes).toString('base64')}`)
  }
  const resource = join(stage, 'launch-plan.txt')
  writeFileSync(resource, plan.join('\n'))
  compile(stageExe, sources, resource)
  unlinkSync(resource)
  if (provision) {
    const result = spawnSync(stageExe, ['provision'], { windowsHide: true, timeout: 20000 })
    assert.equal(result.status, 0, `provision failed: ${String(result.stderr)}`)
  }
  return { stage, stageExe }
}

const results = []
function record(name, ok, detail) { results.push({ name, ok, detail }); if (!ok) process.exitCode = 1 }
async function scenario(name, fn) {
  let built
  try {
    built = buildStage(name.startsWith('old v1') ? { header: 'longbridge-windows-v1', provision: false } : {})
    const detail = await fn(built)
    record(name, true, detail)
  } catch (error) {
    record(name, false, String(error && error.stack || error))
  } finally {
    if (built) { try { safeRemove(built.stage, root, 'stage-') } catch (e) { record(`${name} cleanup`, false, String(e)) } }
  }
}

try {
  assert.equal(process.platform, 'win32', 'pins evidence requires Windows')
  buildDesktop()
  const nonce = randomBytes(32)
  const goodChallenge = frame(T.challenge, challengeBody(nonce, exeDigest, asarDigest))

  await scenario('happy handshake + clean release', async ({ stageExe, stage }) => {
    const { code, frames } = await drive(stageExe, randomUUID(), { first: goodChallenge, onProof: [frame(T.boot, Buffer.from('{}'))], onReady: requestsAndFinish() })
    assert.equal(code, 0, `expected clean exit, got ${code}`)
    assert.deepEqual(frames.map(f => f.type), [T.proof, T.ready, T.output, T.output, T.output, T.output, T.output, T.end, T.clean])
    assert.equal(frames[0].body.length, 64)
    assert.ok(frames[0].body.subarray(0, 32).equals(nonce), 'Proof nonce must echo Challenge nonce')
    assert.deepEqual(readdirSync(join(stage, 'homes')), [], 'run home must be released')
    return `exit=0 frames=${frames.length} nonce-bound homes-empty`
  })

  await scenario('same version, different exe bytes -> reject', async ({ stageExe }) => {
    const bad = Buffer.from(exeDigest); bad[0] ^= 0xff
    const { code, frames } = await drive(stageExe, randomUUID(), { first: frame(T.challenge, challengeBody(nonce, bad, asarDigest)) })
    assert.equal(code, 3, `expected supervisor reject, got ${code}`)
    assert.ok(!frames.some(f => f.type === T.proof), 'no Proof when exe digest mismatches')
    return `exit=${code} no-proof`
  })

  await scenario('same version, different asar bytes -> reject', async ({ stageExe }) => {
    const bad = Buffer.from(asarDigest); bad[31] ^= 0xff
    const { code, frames } = await drive(stageExe, randomUUID(), { first: frame(T.challenge, challengeBody(nonce, exeDigest, bad)) })
    assert.equal(code, 3, `expected supervisor reject, got ${code}`)
    assert.ok(!frames.some(f => f.type === T.proof), 'no Proof when asar digest mismatches')
    return `exit=${code} no-proof`
  })

  await scenario('hard-linked exe (nlink>1) -> reject', async ({ stageExe }) => {
    const link = join(root, 'exe-hardlink')
    linkSync(exePath, link)
    try {
      assert.equal(lstatSync(exePath).nlink, 2)
      const { code } = await drive(stageExe, randomUUID(), { first: goodChallenge })
      assert.equal(code, 2, `expected entry pin reject, got ${code}`)
      return `exit=${code} nlink=2`
    } finally { unlinkSync(link) }
  })

  await scenario('hard-linked companion asset (nlink>1) -> reject', async ({ stageExe, stage }) => {
    const link = join(root, 'package-hardlink')
    linkSync(join(stage, 'package.json'), link)
    try {
      assert.equal(lstatSync(join(stage, 'package.json')).nlink, 2)
      const { code } = await drive(stageExe, randomUUID(), { first: goodChallenge })
      assert.equal(code, 2, `expected entry asset pin reject, got ${code}`)
      return `exit=${code} asset-nlink=2`
    } finally { unlinkSync(link) }
  })

  await scenario('exe path is a directory -> reject', async ({ stageExe }) => {
    const backup = join(root, 'exe-backup')
    renameSync(exePath, backup)
    mkdirSync(exePath)
    try {
      const { code } = await drive(stageExe, randomUUID(), { first: goodChallenge })
      assert.equal(code, 2, `expected entry pin reject, got ${code}`)
      return `exit=${code} directory`
    } finally { rmdirSync(exePath); renameSync(backup, exePath) }
  })

  await scenario('exe held by a writer (cannot lock) -> reject', async ({ stageExe }) => {
    const fd = openSync(exePath, 'r+') // write access; Entry's read-only share-refusing pin must fail
    try {
      const { code } = await drive(stageExe, randomUUID(), { first: goodChallenge })
      assert.equal(code, 2, `expected entry pin reject, got ${code}`)
      return `exit=${code} locked`
    } finally { closeSync(fd) }
  })

  await scenario('non-empty homes preserved and rejected before CreateRun', async ({ stageExe, stage }) => {
    const sentinel = join(stage, 'homes', 'legacy.txt')
    writeFileSync(sentinel, 'keep me')
    const { code } = await drive(stageExe, randomUUID(), { first: goodChallenge })
    assert.equal(code, 2, `expected non-empty homes reject, got ${code}`)
    assert.equal(readFileSync(sentinel, 'utf8'), 'keep me', 'legacy content must be preserved')
    return `exit=${code} legacy-preserved`
  })

  await scenario('bare Boot before Challenge -> reject', async ({ stageExe }) => {
    const { code, frames } = await drive(stageExe, randomUUID(), { first: frame(T.boot, Buffer.from('{}')) })
    assert.equal(code, 3, `expected reject, got ${code}`)
    assert.ok(!frames.some(f => f.type === T.proof), 'no Proof for bare Boot')
    return `exit=${code} no-proof`
  })

  await scenario('Challenge wrong length (95) -> reject', async ({ stageExe }) => {
    const { code, frames } = await drive(stageExe, randomUUID(), { first: rawFrame(T.challenge, randomBytes(95)) })
    assert.equal(code, 3, `expected reject, got ${code}`)
    assert.ok(!frames.some(f => f.type === T.proof))
    return `exit=${code} bad-length`
  })

  await scenario('replayed Challenge after Proof -> reject', async ({ stageExe }) => {
    const replay = frame(T.challenge, challengeBody(randomBytes(32), exeDigest, asarDigest))
    const { code, frames } = await drive(stageExe, randomUUID(), { first: goodChallenge, onProof: [replay] })
    assert.equal(code, 3, `expected reject, got ${code}`)
    assert.deepEqual(frames.map(f => f.type), [T.proof], 'only the first Proof, then sealed')
    return `exit=${code} replay-sealed`
  })

  await scenario('companion asset bytes changed -> digest reject', async ({ stageExe, stage }) => {
    const asset = join(stage, 'research-windows-wire.js')
    writeFileSync(asset, Buffer.concat([readFileSync(asset), Buffer.from('\n// tampered\n')]))
    const { code } = await drive(stageExe, randomUUID(), { first: goodChallenge })
    assert.equal(code, 2, `expected asset digest reject, got ${code}`)
    return `exit=${code} asset-digest`
  })

  await scenario('old v1 launch plan -> reject', async ({ stageExe }) => {
    const { code } = await drive(stageExe, randomUUID(), { first: goodChallenge })
    assert.equal(code, 2, `expected old-plan reject, got ${code}`)
    return `exit=${code} v1-plan`
  })

  await scenario('archive held by a writer (cannot lock) -> reject', async ({ stageExe }) => {
    const fd = rawFs.openSync(asarPath, 'r+') // write access; Entry's read-only archive pin must fail
    try {
      const { code } = await drive(stageExe, randomUUID(), { first: goodChallenge })
      assert.equal(code, 2, `expected archive pin reject, got ${code}`)
      return `exit=${code} archive-locked`
    } finally { closeSync(fd) }
  })
} catch (error) {
  record('setup', false, String(error && error.stack || error))
} finally {
  try { safeRemove(root, tmpdir(), 'lb-research-pins-') }
  catch (e) { record('root cleanup', false, String(e)) }
}

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} :: ${r.detail}`)
const failed = results.filter(r => !r.ok).length
console.log(`pins evidence: ${results.length - failed}/${results.length} passed`)
if (failed) process.exitCode = 1
