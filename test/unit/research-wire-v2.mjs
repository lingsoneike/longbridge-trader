import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  createResearchWireGate, decodeResearchWireBoot, encodeResearchWireBoot, encodeResearchWireFrame as encode,
  readResearchWireFrames as frames, researchChallengeBytes, researchProofBytes, researchWireBootSchema,
  researchWireDirection as D, researchWireType as T,
} from '../../lib/team/research-windows-wire.js'

// One vector file drives both implementations: this module applies every line
// to the JS module, and the C# ResearchWireVectors.exe (compiled from
// lib/team/ResearchWindowsWire.cs + test/unit/ResearchWireVectors.cs with the
// same .NET Framework csc the release build uses) applies the identical bytes
// to the C# module. Neither side takes expectations from the other.
//   G|name|host|H:05:60,B:85:40,...|ok|complete   gate accepts all; RequireComplete passes
//   G|name|host|...|ok|incomplete                   gate accepts all; RequireComplete throws
//   G|name|host|...|reject|<n>                     n-th frame (0-based) is rejected, gate stays sealed
//   R|name|H|<hex stream>|05,01,02                 reader parses exactly these type bytes before EOF
//   R|name|H|<hex stream>|reject:<n>               reader fails after n frames and stays failed
//   W|name|H|05|60|<hex>                           Write/encode of that frame yields exactly these bytes
//   W|name|H|85|40|reject                          that frame is not writable in that direction
// Directions: H hostInput, B brokerOutput, S supervisorOutput. `host` selects
// allowSupervisorClean (Host gate); `broker` selects the plain gate.
const context = { schema: 'longbridge-research-input-v1', symbols: ['700.HK'], rules: [], factsAvailable: false, orderAuthority: false }
const config = { endpoint: 'https://no-network.invalid/v1/chat/completions', model: 'offline-only', apiKey: 'fixture-only', timeoutMs: 1200 }
const opts = { timeout: 60000 }
const direction = { H: D.hostInput, B: D.brokerOutput, S: D.supervisorOutput }

// size is the unsigned 32-bit header field; -1 stands for 0xFFFFFFFF.
const frame = (dir, type, size) => `${dir}:${type.toString(16).padStart(2, '0')}:${(size >>> 0).toString(16)}`
const CH = frame('H', T.challenge, researchChallengeBytes), PB = frame('B', T.proof, researchProofBytes), PS = frame('S', T.proof, researchProofBytes)
const BOOT = frame('H', T.boot, 0x100), RB = frame('B', T.ready, 0), RS = frame('S', T.ready, 0)
const REQ = frame('H', T.request, 0x10), OB = frame('B', T.output, 0x20), OS = frame('S', T.output, 0x20)
const FIN = frame('H', T.finish, 0), EB = frame('B', T.end, 0), ES = frame('S', T.end, 0), CLEAN = frame('S', T.clean, 0), CAN = frame('H', T.cancel, 0)
const times = (f, n) => Array(n).fill(f)
const seq = (...parts) => parts.flat().join(',')
const brokerLeg = seq(CH, PB, BOOT, RB, times(REQ, 5), times(OB, 5), FIN, EB)
const hostLeg = seq(CH, PS, BOOT, RS, REQ, OS, REQ, OS, REQ, OS, REQ, OS, REQ, OS, FIN, ES)

const gateVectors = [
  ['broker-full-handshake', 'broker', brokerLeg, 'ok', 'complete'],
  ['host-full-handshake-with-clean', 'host', seq(hostLeg, CLEAN), 'ok', 'complete'],
  ['host-without-clean-is-incomplete', 'host', hostLeg, 'ok', 'incomplete'],
  ['broker-without-clean-is-complete', 'broker', brokerLeg, 'ok', 'complete'],
  ['host-gate-accepts-proof-on-supervisor-output', 'host', seq(CH, PS, BOOT, RS, times(REQ, 5), OS, FIN, ES, CLEAN), 'ok', 'complete'],
  ['cancel-before-challenge-seals', 'host', seq(CAN, CH), 'reject', '1'],
  ['cancel-after-challenge-seals', 'host', seq(CH, CAN, PS), 'reject', '2'],
  // Legacy protocol: Boot without Challenge/Proof, or Ready after a bare Boot.
  ['legacy-bare-boot-rejected', 'host', seq(BOOT), 'reject', '0'],
  ['legacy-bare-boot-rejected-broker', 'broker', seq(BOOT, RB), 'reject', '0'],
  ['legacy-ready-after-bare-boot', 'host', seq(RS), 'reject', '0'],
  // Early frames.
  ['early-proof-rejected', 'broker', seq(PB), 'reject', '0'],
  ['early-proof-from-supervisor-rejected', 'host', seq(PS), 'reject', '0'],
  ['early-ready-rejected', 'broker', seq(RB), 'reject', '0'],
  ['early-request-rejected', 'broker', seq(REQ), 'reject', '0'],
  ['boot-after-challenge-without-proof', 'broker', seq(CH, BOOT), 'reject', '1'],
  ['ready-after-challenge-without-proof', 'broker', seq(CH, RB), 'reject', '1'],
  ['request-after-challenge-without-proof', 'broker', seq(CH, REQ), 'reject', '1'],
  // Duplicates / cross-round / out of order.
  ['duplicate-challenge', 'broker', seq(CH, CH), 'reject', '1'],
  ['duplicate-proof-same-direction', 'broker', seq(CH, PB, PB), 'reject', '2'],
  ['duplicate-proof-cross-direction', 'host', seq(CH, PB, PS), 'reject', '2'],
  ['second-proof-after-boot', 'host', seq(CH, PS, BOOT, PB), 'reject', '3'],
  ['second-challenge-after-proof', 'broker', seq(CH, PB, CH), 'reject', '2'],
  ['second-boot', 'broker', seq(CH, PB, BOOT, BOOT), 'reject', '3'],
  ['proof-after-end', 'broker', seq(brokerLeg, PB), 'reject', '16'],
  ['proof-after-clean', 'host', seq(hostLeg, CLEAN, PS), 'reject', '17'],
  // Wrong direction.
  ['proof-on-host-input', 'broker', seq(frame('H', T.proof, 64)), 'reject', '0'],
  ['challenge-on-broker-output', 'broker', seq(frame('B', T.challenge, 96)), 'reject', '0'],
  ['challenge-on-supervisor-output', 'host', seq(frame('S', T.challenge, 96)), 'reject', '0'],
  ['clean-on-broker-output', 'broker', seq(brokerLeg, frame('B', T.clean, 0)), 'reject', '16'],
  // Wrong length (short, long, empty).
  ['challenge-95', 'broker', seq(frame('H', T.challenge, 95)), 'reject', '0'],
  ['challenge-97', 'broker', seq(frame('H', T.challenge, 97)), 'reject', '0'],
  ['challenge-empty', 'broker', seq(frame('H', T.challenge, 0)), 'reject', '0'],
  ['proof-63', 'broker', seq(CH, frame('B', T.proof, 63)), 'reject', '1'],
  ['proof-65', 'broker', seq(CH, frame('B', T.proof, 65)), 'reject', '1'],
  ['proof-empty', 'broker', seq(CH, frame('B', T.proof, 0)), 'reject', '1'],
  ['boot-oversize', 'broker', seq(CH, PB, frame('H', T.boot, 24 * 1024 + 1)), 'reject', '2'],
  ['request-oversize', 'broker', seq(CH, PB, BOOT, RB, frame('H', T.request, 16 * 1024 + 1)), 'reject', '4'],
  ['output-oversize', 'broker', seq(CH, PB, BOOT, RB, REQ, frame('B', T.output, 64 * 1024 + 1)), 'reject', '5'],
  ['unknown-type', 'broker', seq(frame('H', 0x06, 1)), 'reject', '0'],
  ['negative-size', 'broker', seq(frame('H', T.challenge, -1)), 'reject', '0'],
  // Original five-RPC budget is not relaxed by the handshake.
  ['finish-after-four-requests', 'broker', seq(CH, PB, BOOT, RB, times(REQ, 4), FIN), 'reject', '8'],
  ['sixth-request', 'broker', seq(CH, PB, BOOT, RB, times(REQ, 6)), 'reject', '9'],
  ['finish-before-any-request', 'broker', seq(CH, PB, BOOT, RB, FIN), 'reject', '4'],
  ['ready-twice', 'broker', seq(CH, PB, BOOT, RB, RB), 'reject', '4'],
  ['end-before-finish', 'broker', seq(CH, PB, BOOT, RB, times(REQ, 5), OB, EB), 'reject', '10'],
  // Original output budgets stay exactly where they were: 512 frames, 256 KiB in total.
  ['output-512-frames', 'broker', seq(CH, PB, BOOT, RB, times(REQ, 5), times(frame('B', T.output, 1), 512), FIN, EB), 'ok', 'complete'],
  ['output-513th-frame', 'broker', seq(CH, PB, BOOT, RB, times(REQ, 5), times(frame('B', T.output, 1), 513)), 'reject', String(4 + 5 + 512)],
  ['output-256KiB-exact', 'broker', seq(CH, PB, BOOT, RB, times(REQ, 5), times(frame('B', T.output, 64 * 1024), 4), FIN, EB), 'ok', 'complete'],
  ['output-256KiB-plus-one', 'broker', seq(CH, PB, BOOT, RB, times(REQ, 5), times(frame('B', T.output, 64 * 1024), 4), frame('B', T.output, 1)), 'reject', String(4 + 5 + 4)],
  ['output-64KiB-plus-one-frame', 'broker', seq(CH, PB, BOOT, RB, times(REQ, 5), frame('B', T.output, 64 * 1024 + 1)), 'reject', '9'],
]

const wire = (dir, type, body) => encode(dir, type, Buffer.alloc(body))
// Invalid frames the encoder refuses are built byte by byte for the reader.
const raw = (dir, type, body) => { const bytes = Buffer.alloc(5 + body); bytes[0] = type; bytes.writeUInt32BE(body, 1); return bytes }
// A complete output frame: 5-byte header plus `body` bytes of payload.
// raw() already allocates the zero-filled body; fill it so a truncated body is distinguishable.
const fullFrame = (dir, type, body) => raw(dir, type, body).fill(1, 5)
const outputFrame = (dir, body) => fullFrame(dir, T.output, body)
const oneByteFrame = dir => outputFrame(dir, 1)
const body = (type, size) => wire(D.hostInput, type, size).subarray(5)
const stream = (...parts) => Buffer.concat(parts.map(part => typeof part === 'string' ? Buffer.from(part, 'hex') : part)).toString('hex')
const hostStream = stream(wire(D.hostInput, T.challenge, 96), wire(D.hostInput, T.boot, 0x100), ...times(wire(D.hostInput, T.request, 0x10), 5), wire(D.hostInput, T.finish, 0))
const brokerStream = stream(wire(D.brokerOutput, T.proof, 64), wire(D.brokerOutput, T.ready, 0), ...times(wire(D.brokerOutput, T.output, 0x20), 5), wire(D.brokerOutput, T.end, 0))
const supervisorStream = stream(wire(D.supervisorOutput, T.proof, 64), wire(D.supervisorOutput, T.ready, 0), wire(D.supervisorOutput, T.output, 0x20), wire(D.supervisorOutput, T.end, 0), wire(D.supervisorOutput, T.clean, 0))
const headerOnly = (dir, type, size) => raw(dir, type, size).subarray(0, 5).toString('hex')
const typeBytes = (types) => types.map(t => t.toString(16).padStart(2, '0')).join(',')
const expectHost = typeBytes([T.challenge, T.boot, ...times(T.request, 5), T.finish])

const readerVectors = [
  ['host-input-full-stream', 'H', hostStream, expectHost],
  ['host-input-full-stream-plus-cancel', 'H', stream(hostStream, wire(D.hostInput, T.cancel, 0)), `${expectHost},${T.cancel.toString(16).padStart(2, '0')}`],
  ['host-input-tenth-frame-rejected', 'H', stream(hostStream, wire(D.hostInput, T.cancel, 0), wire(D.hostInput, T.cancel, 0)), 'reject:9'],
  ['host-input-budget-is-exactly-boot-requests-challenge', 'H',
    stream(wire(D.hostInput, T.challenge, 96), wire(D.hostInput, T.boot, 24 * 1024), ...times(wire(D.hostInput, T.request, 16 * 1024), 5), wire(D.hostInput, T.finish, 0)), expectHost],
  ['broker-output-full-stream', 'B', brokerStream, typeBytes([T.proof, T.ready, ...times(T.output, 5), T.end])],
  ['supervisor-output-full-stream', 'S', supervisorStream, typeBytes([T.proof, T.ready, T.output, T.end, T.clean])],
  ['supervisor-output-proof-oversize', 'S', stream(raw(D.supervisorOutput, T.proof, 65)), 'reject:0'],
  // Reader budgets mirror the gate: 512 one-byte frames parse, the 513th fails; 4 × 64 KiB parse, one more byte fails.
  ['broker-output-512-frames', 'B', stream(fullFrame(D.brokerOutput, T.proof, 64), ...times(oneByteFrame('B'), 512)), `${T.proof.toString(16).padStart(2, '0')},${Array(512).fill(T.output.toString(16).padStart(2, '0')).join(',')}`],
  // The reader's budget is the whole-direction frame count (512 outputs + 4 control frames); the gate enforces the 512-output split.
  ['broker-output-517th-frame', 'B', stream(fullFrame(D.brokerOutput, T.proof, 64), ...times(oneByteFrame('B'), 516)), 'reject:516'],
  ['broker-output-256KiB-plus-one', 'B', stream(fullFrame(D.brokerOutput, T.proof, 64), ...times(outputFrame('B', 64 * 1024), 4), oneByteFrame('B')), 'reject:5'],
  ['broker-output-clean-rejected', 'B', stream(wire(D.brokerOutput, T.ready, 0), raw(D.brokerOutput, T.clean, 0)), 'reject:1'],
  ['truncated-challenge', 'H', stream(wire(D.hostInput, T.challenge, 96)).slice(0, (5 + 10) * 2), 'reject:0'],
  ['truncated-challenge-header', 'H', headerOnly(D.hostInput, T.challenge, 96).slice(0, 3 * 2), 'reject:0'],
  ['truncated-boot', 'H', stream(wire(D.hostInput, T.challenge, 96), wire(D.hostInput, T.boot, 0x100)).slice(0, (5 + 96 + 5 + 8) * 2), 'reject:1'],
  ['challenge-95-bytes', 'H', stream(raw(D.hostInput, T.challenge, 95)), 'reject:0'],
  ['challenge-97-bytes', 'H', stream(raw(D.hostInput, T.challenge, 97)), 'reject:0'],
  ['proof-63-bytes', 'B', stream(raw(D.brokerOutput, T.proof, 63)), 'reject:0'],
  ['proof-on-host-input', 'H', stream(raw(D.hostInput, T.proof, 64)), 'reject:0'],
  ['challenge-on-broker-output', 'B', stream(raw(D.brokerOutput, T.challenge, 96)), 'reject:0'],
  ['legacy-stream-parses-without-order-check', 'H', stream(wire(D.hostInput, T.boot, 0x100)), typeBytes([T.boot])],
]

const writeVectors = [
  ['challenge', 'H', T.challenge, 96], ['boot', 'H', T.boot, 0x100], ['request', 'H', T.request, 0x10],
  ['finish', 'H', T.finish, 0], ['cancel', 'H', T.cancel, 0],
  ['proof-broker', 'B', T.proof, 64], ['ready', 'B', T.ready, 0], ['output', 'B', T.output, 0x20], ['end', 'B', T.end, 0],
  ['proof-supervisor', 'S', T.proof, 64], ['clean', 'S', T.clean, 0],
].map(([name, dir, type, size]) => [`write-${name}`, dir, type, size, wire(direction[dir], type, size).toString('hex')])
const writeRejects = [
  ['proof-host-input', 'H', T.proof, 64], ['challenge-broker-output', 'B', T.challenge, 96], ['clean-broker-output', 'B', T.clean, 0],
  ['challenge-95', 'H', T.challenge, 95], ['challenge-97', 'H', T.challenge, 97], ['challenge-empty', 'H', T.challenge, 0],
  ['proof-63', 'B', T.proof, 63], ['proof-65', 'B', T.proof, 65], ['boot-oversize', 'H', T.boot, 24 * 1024 + 1], ['boot-empty', 'H', T.boot, 0],
].map(([name, dir, type, size]) => [`write-reject-${name}`, dir, type, size, 'reject'])

const lines = [
  ...gateVectors.map(([name, mode, sequence, verdict, detail]) => `G|${name}|${mode}|${sequence}|${verdict}|${detail}`),
  ...readerVectors.map(([name, dir, hex, expected]) => `R|${name}|${dir}|${hex}|${expected}`),
  ...writeVectors.map(([name, dir, type, size, hex]) => `W|${name}|${dir}|${type.toString(16)}|${size.toString(16)}|${hex}`),
  ...writeRejects.map(([name, dir, type, size, verdict]) => `W|${name}|${dir}|${type.toString(16)}|${size.toString(16)}|${verdict}`),
]
const rejected = fn => { try { fn() } catch (error) { return error?.code === 'RESEARCH_WINDOWS_WIRE' } return false }

function applyGate({ name, mode, sequence, verdict, detail }) {
  const gate = createResearchWireGate({ allowSupervisorClean: mode === 'host' })
  const steps = sequence.split(',').map(step => { const [dir, type, size] = step.split(':'); return [direction[dir], Number.parseInt(type, 16), Number.parseInt(size, 16)] })
  const rejectAt = verdict === 'reject' ? Number(detail) : -1
  steps.forEach(([dir, type, size], index) => {
    const failed = rejected(() => gate.accept(dir, type, size))
    if (index === rejectAt) {
     assert.equal(failed, true, `vector must reject frame ${index}`)
      assert.equal(rejected(() => gate.accept(dir, type, size)), true, 'gate stays sealed after a rejection')
    } else if (verdict === 'ok' || index < rejectAt) assert.equal(failed, false, `${name}: frame ${index} must be accepted`)
    else if (verdict === 'reject') assert.equal(failed, true, `${name}: frame ${index} after the rejection must stay rejected`)
  })
  if (verdict === 'ok') assert.equal(rejected(() => gate.requireComplete()), detail === 'incomplete', `RequireComplete ${detail}`)
  else assert.ok(steps.length > rejectAt, 'rejection index inside sequence')
}

async function applyReader(dir, hex, expected) {
  const bytes = Buffer.from(hex, 'hex')
  const parsed = []
  let failure
  // Byte-at-a-time chunks force every header/body split across chunk boundaries.
  const source = (async function* () { for (const byte of bytes) yield Buffer.from([byte]) })()
  try { for await (const { type, body } of frames(direction[dir], source)) { parsed.push(type); body.fill(0) } }
  catch (error) { failure = error }
  const whole = []
  let wholeFailure
  try { for await (const { type } of frames(direction[dir], [bytes])) whole.push(type) } catch (error) { wholeFailure = error }
  if (expected.startsWith('reject:')) {
    assert.equal(failure?.code, 'RESEARCH_WINDOWS_WIRE', 'byte-wise read must fail')
    assert.equal(parsed.length, Number(expected.slice(7)), 'frames parsed before failure')
    assert.equal(wholeFailure?.code, 'RESEARCH_WINDOWS_WIRE', 'single-chunk read must fail')
    assert.deepEqual(whole, parsed)
  } else {
    assert.equal(failure, undefined, 'stream must parse completely')
    assert.equal(wholeFailure, undefined, 'single-chunk read must parse completely')
    assert.deepEqual(parsed.map(t => t.toString(16).padStart(2, '0')), expected.split(','))
    assert.deepEqual(whole, parsed)
  }
}

test('JS gate, reader and writer accept the shared wire vectors', opts, async () => {
  for (const line of lines) {
    const [kind, name, ...rest] = line.split('|')
    if (kind === 'G') applyGate({ name, mode: rest[0], sequence: rest[1], verdict: rest[2], detail: rest[3] })
    else if (kind === 'R') await applyReader(rest[0], rest[1], rest[2])
    else {
      const [dir, type, size, expected] = rest
      if (expected === 'reject') assert.equal(rejected(() => encode(direction[dir], Number.parseInt(type, 16), Buffer.alloc(Number.parseInt(size, 16)))), true, name)
      else assert.equal(encode(direction[dir], Number.parseInt(type, 16), Buffer.alloc(Number.parseInt(size, 16))).toString('hex'), expected, name)
    }
  }
  assert.ok(gateVectors.length >= 30 && readerVectors.length >= 10 && writeVectors.length === 11 && writeRejects.length === 10)
})

test('Boot capsule is schema v2 and rejects the v1 schema', opts, () => {
  assert.equal(researchWireBootSchema, 'longbridge-windows-bootstrap-v2')
  const encoded = encodeResearchWireBoot(context, config)
  assert.equal(encoded[0], T.boot)
  const parsed = JSON.parse(encoded.subarray(5).toString('utf8'))
  assert.equal(parsed.schema, 'longbridge-windows-bootstrap-v2')
  assert.deepEqual(decodeResearchWireBoot(encoded.subarray(5)), { schema: 'longbridge-windows-bootstrap-v2', context, config })
  const legacy = Buffer.from(JSON.stringify({ schema: 'longbridge-windows-bootstrap-v1', context, config }))
  assert.equal(rejected(() => decodeResearchWireBoot(legacy)), true)
  assert.equal(rejected(() => decodeResearchWireBoot(encoded.subarray(5))), false)
  // Unknown extra field or duplicate key is not a canonical encoding.
  const extra = Buffer.from(JSON.stringify({ schema: 'longbridge-windows-bootstrap-v2', context, config, proof: Buffer.alloc(64).toString('hex') }))
  assert.equal(rejected(() => decodeResearchWireBoot(extra)), true)
})

test('C# ResearchWindowsWire passes the identical vector file', opts, t => {
  // The release build is Windows-only (.NET Framework csc); elsewhere the JS leg still runs in full.
  if (process.platform !== 'win32') return t.skip('RESEARCH_WIRE_CSHARP_WINDOWS_ONLY: .NET Framework csc exists only on Windows')
  const compiler = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  assert.ok(existsSync(compiler), 'RESEARCH_WIRE_CSHARP_COMPILER_MISSING: the release build requires this csc; a missing compiler is a failure, not a skip')
  const stage = mkdtempSync(join(tmpdir(), 'research-wire-vectors-'))
  // Recursive removal is only ever aimed at the freshly created stage under the temp root.
  const removeStage = () => {
    assert.ok(isAbsolute(stage) && stage.startsWith(resolve(tmpdir()) + sep) && basename(stage).startsWith('research-wire-vectors-'), `refusing to remove ${stage}`)
    rmSync(stage, { recursive: true, force: true })
  }
  try {
    const vectors = join(stage, 'vectors.txt')
    const exe = join(stage, 'ResearchWireVectors.exe')
    writeFileSync(vectors, lines.join('\n'))
    const compile = spawnSync(compiler, ['/nologo', '/noconfig', '/utf8output', '/target:exe', '/warnaserror', '/optimize+',
      `/r:${join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'System.dll')}`,
      `/r:${join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'System.Core.dll')}`,
      `/out:${exe}`, fileURLToPath(new URL('../../lib/team/ResearchWindowsWire.cs', import.meta.url)), fileURLToPath(new URL('./ResearchWireVectors.cs', import.meta.url))], {
      cwd: stage, env: { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', TEMP: stage, TMP: stage }, windowsHide: true, timeout: 60000, encoding: 'utf8',
    })
    assert.equal(compile.status, 0, `RESEARCH_WIRE_CSHARP_COMPILE: ${compile.stdout}${compile.stderr}`)
    const run = spawnSync(exe, [vectors], { cwd: stage, windowsHide: true, timeout: 60000, encoding: 'utf8' })
    assert.equal(run.status, 0, `RESEARCH_WIRE_CSHARP_VECTORS: ${run.stdout}${run.stderr}`)
    assert.equal(run.stdout.trim().split('\n').filter(l => l.startsWith('ok ')).length, lines.length, 'every vector reported ok by C#')
    assert.ok(run.stdout.trim().endsWith(`PASS ${lines.length} passed 0 failed`), run.stdout)
    assert.equal(readFileSync(vectors, 'utf8'), lines.join('\n'))
  } finally { removeStage() }
})
