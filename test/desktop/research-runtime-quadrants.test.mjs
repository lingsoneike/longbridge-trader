import test from 'node:test'
import strict from 'node:assert/strict'
import { join } from 'node:path'
import {
  cells, expectedRpc, judgeCell, completeMatrix, replaceApprovalAnchor, offlineBroker,
} from './research-runtime-quadrants.mjs'

const identity = Object.freeze({
  version: '0.3.0-rc.4', adapter: 'sdk-v1', desktopSha256: '1'.repeat(64),
  asarSha256: '2'.repeat(64), assetsSha256: '3'.repeat(64),
})
const root = process.platform === 'win32' ? 'C:\\offline' : '/offline'
const executable = join(root, 'ResearchWindows.exe')
const sha256 = 'a'.repeat(64)
const runCwd = join(root, 'homes', `lb-run-${'a'.repeat(32)}`)

test('only four distinct successful mode/input intersections constitute evidence', () => {
  const rows = cells.map(cell => ({ ...cell, passed: true, reasons: [] }))
  strict.equal(completeMatrix(rows), true)
  for (const i of rows.keys()) {
    strict.equal(completeMatrix(rows.filter((_, j) => i !== j)), false)
    for (const wrong of [rows[(i+1)%4], { ...rows[i], passed: false }, { ...rows[i], reasons: ['error'] },
      { ...rows[i], tape: !rows[i].tape }, { ...rows[i], mode: 'live' }]) {
      strict.equal(completeMatrix(rows.with(i, wrong)), false)
    }
  }
})

test('approval anchor is replaced only when one exact single-line anchor matches', () => {
  const changed = replaceApprovalAnchor('const before = 1\nconst approvals = Object.freeze([])\nconst after = 2\n', identity)
  const lines = changed.split('\n')
  strict.equal(lines[0], 'const before = 1')
  strict.equal(lines[2], 'const after = 2')
  const match = /^const approvals = Object\.freeze\(\[(\{.*\})\]\)$/u.exec(lines[1])
  strict.ok(match)
  strict.deepEqual(JSON.parse(match[1]), identity)
  const existing = 'const approvals = Object.freeze([{"version":"old","adapter":"old","desktopSha256":"0","asarSha256":"0","assetsSha256":"0"}])'
  strict.ok(replaceApprovalAnchor(existing, identity).includes(JSON.stringify(identity)))
  strict.ok(replaceApprovalAnchor('// const approvals = Object.freeze([])\nconst approvals = Object.freeze([])\n', identity)
    .startsWith('// const approvals'))
  strict.throws(() => replaceApprovalAnchor('const approvals = Object.freeze([\n])\n', identity), /APPROVAL_ANCHOR/u)
  strict.throws(() => replaceApprovalAnchor('const approvals = Object.freeze([])\nconst approvals = Object.freeze([])\n', identity), /APPROVAL_ANCHOR/u)
  strict.ok(replaceApprovalAnchor('const approvals = Object.freeze([1])\n', identity).includes(JSON.stringify(identity)))
  strict.throws(() => replaceApprovalAnchor('const approvals = Object.freeze([])\n', { ...identity, extra: true }), /APPROVAL_IDENTITY/u)
  strict.throws(() => replaceApprovalAnchor('const approvals = Object.freeze([])\n', { ...identity, asarSha256: 'xyz' }), /APPROVAL_IDENTITY/u)
})

function observation(cell) {
  const tape = {
    source: 'longbridge-cli-trades', symbol: '700.HK',
    ticks: [
      { at: 1700000000000, price: '10.500', volume: 100, regular: true },
      { at: 1700000001000, price: '10.500', volume: 100, regular: true },
    ],
  }
  const schema = cell.tape ? 'longbridge-research-input-v2' : 'longbridge-research-input-v1'
  const contextSha256 = 'd'.repeat(64)
  return {
    broker:{ submit:0, replace:0, cancel:0, cli:0, orders:0, tapeReads:Number(cell.tape) },
    error: null, evidenceInvalid: 0, expectedInput: contextSha256, expectedElectron: 'offline',
    events: [
      { kind: 'guard-ready', electron: 'offline', pid: 123 },
      ...['reader', 'reviewer'].map((role, i) => ({ kind: 'model-fetch', call: i+1, role, schema, hasTape: cell.tape,
        contextSha256, tools: 0, providers: 1, orderAuthority: false, pid: 123 })),
    ],
    credentialReads: Array.from({ length: cell.tape ? 3 : 2 }, () => ({ ok: true })),
    ensureCurrentCalls: 4, readTapeCalls: cell.tape ? 1 : 0,
    readTapeArgs: cell.tape ? [{ pipeline: cell.pipeline, mode: cell.mode, signalIsAbortSignal: true }] : [],
    decisions: [{ decision: 'insufficient-data', tape: cell.tape ? tape : null }],
    returnedDraftMatches: true,
    cleanup: { homesEmpty: true, cwdGone: true, evidenceRunMatches: true, runUnique: true },
    spawns: [{
      executable, args: ['00000000-0000-4000-8000-000000000001'], cwd: root,
      envKeys: ['SystemRoot'], close: { code: 0, signal: null }, error: null, exitBeforeObservation: false,
      rpcRequests: expectedRpc.map(call => ({ ...call })), rpcParseError: false, initializeCwd: runCwd,
    }],
    scope: {
      mode: cell.mode, pipeline: cell.pipeline, executable, sha256, endpoint: 'https://no-network.invalid/v1/chat/completions',
      model: 'offline-model', frozen: true, tapeSymbol: cell.tape ? '700.HK' : null,
    },
    expectedExecutable: executable, expectedSha256: sha256,
  }
}

test('the actual-evidence judge accepts both projections and each mutation is observed', () => {
  strict.equal(expectedRpc.length, 5)
  for (const cell of cells) {
    const base = observation(cell)
    strict.deepEqual(judgeCell(base, cell), { passed: true, reasons: [] })
    const cases = [
      ['broker', value => { delete value.broker }],
      ...Object.keys(base.broker).map(key => ['broker', value => { value.broker[key]++ }]),
      ['execution-error', value => { value.error = 'RESEARCH_WINDOWS_LAUNCH' }],
      ['evidence-invalid', value => { value.evidenceInvalid = 1 }],
      ['guard-ready', value => value.events.splice(0, 1)],
      ['sdk-process', value => { value.events[1].pid++ }],
      ['sdk-process', value => { delete value.events[0].electron }],
      ['authority', value => { value.events[1].tools++ }],
      ['authority', value => { value.events[2].providers++ }],
      ['authority', value => { value.events[2].orderAuthority = true }],
      ['model-context-digest', value => { value.expectedInput = 'f'.repeat(64) }],
      ['network-attempt', value => value.events.push({ kind: 'network-attempt', api: 'fetch' })],
      ['guard-error', value => value.events.push({ kind: 'guard-error', failed: ['fetch'] })],
      ['model-rejected', value => value.events.push({ kind: 'model-rejected' })],
      ['model-error', value => value.events.push({ kind: 'model-error' })],
      ['model-roles', value => value.events.splice(2, 1)],
      ['model-projection', value => { value.events.find(event => event.kind === 'model-fetch').schema = 'wrong' }],
      ['model-context-digest', value => { value.events[2].contextSha256 = 'e'.repeat(64) }],
      ['sdk-error', value => value.events.push({ kind: 'sdk-error', error: 'RESEARCH_OFFLINE_SETUP_FAILED' })],
      ['rpc-parse', value => { value.spawns[0].rpcParseError = true }],
      ['rpc-count', value => { value.spawns[0].rpcRequests.pop() }],
      ['rpc-calls', value => { value.spawns[0].rpcRequests[1].method = 'other' }],
      ['rpc-shape', value => { value.spawns[0].rpcRequests[1].sessionId = 7 }],
      ['supervisor-spawn-count', value => { value.spawns.push(value.spawns[0]) }],
      ['supervisor-executable', value => { value.spawns[0].executable = 'C:\\elsewhere\\ResearchWindows.exe' }],
      ['supervisor-cwd', value => { value.spawns[0].cwd = 'C:\\elsewhere' }],
      ['supervisor-args', value => { value.spawns[0].args = [] }],
      ['supervisor-env', value => { value.spawns[0].envKeys = ['SystemRoot', 'PATH'] }],
      ['supervisor-exit', value => { value.spawns[0].close = { code: 1, signal: null } }],
      ['supervisor-exit', value => { delete value.spawns[0].close.code }],
      ['credential-read-count', value => { value.credentialReads.push({ ok: true }) }],
      ['homes-cleanup', value => { delete value.cleanup.homesEmpty }],
      ['supervisor-error', value => { value.spawns[0].error = 'spawn-error' }],
      ['supervisor-exit-unobserved', value => { value.spawns[0].exitBeforeObservation = true }],
      ['initialize-cwd', value => { value.spawns[0].initializeCwd = `C:\\elsewhere\\homes\\lb-run-${'a'.repeat(32)}` }],
      ['credential-read-key', value => { value.credentialReads[0].ok = false }],
      ['ensure-current', value => { value.ensureCurrentCalls = 0 }],
      ['read-tape-count', value => { value.readTapeCalls = cell.tape ? 0 : 1 }],
      ['read-tape-binding', value => { if (cell.tape) value.readTapeArgs[0].mode = 'wrong' }],
      ['decision', value => { value.decisions[0].decision = 'no-trade' }],
      ['returned-draft', value => { value.returnedDraftMatches = false }],
      ['homes-cleanup', value => { value.cleanup.homesEmpty = false }],
      ['cwd-cleanup', value => { value.cleanup.cwdGone = false }],
      ['evidence-run-binding', value => { value.cleanup.evidenceRunMatches = false }],
      ['run-not-unique', value => { value.cleanup.runUnique = false }],
      ['unrecognized-event', value => { value.events.push({ kind: 'unknown' }) }],
      ['scope', value => { value.scope.tapeSymbol = null }],
    ]
    for (const [reason, mutate] of cases) {
      if (reason === 'read-tape-binding' && !cell.tape) continue
      if (reason === 'scope' && !cell.tape) continue
      const value = observation(cell)
      mutate(value)
      const verdict = judgeCell(value, cell)
      strict.equal(verdict.passed, false, reason)
      strict.ok(verdict.reasons.includes(reason), `${reason} not reported: ${verdict.reasons.join(',')}`)
    }
    const missingTape = observation(cell)
    if (cell.tape) missingTape.decisions[0].tape = null
    if (cell.tape) strict.ok(judgeCell(missingTape, cell).reasons.includes('decision-tape'))
  }
})

test('the judge rejects a structurally incomplete observation rather than trusting it', () => {
  strict.throws(() => judgeCell(null, cells[0]), /OBSERVATION_SHAPE/u)
  strict.throws(() => judgeCell({}, cells[0]), /OBSERVATION_SHAPE/u)
})

test('in-memory transport counts even blocked or swallowed broker writes', async () => {
  const { getContexts } = await import('../../lib/sdk.js')
  const { runCli } = await import('../../lib/cli.js')
  const broker = await offlineBroker()
  try {
    const { trade } = getContexts()
    for (const method of ['submitOrder','replaceOrder','modifyOrder','cancelOrder']) {
      strict.throws(() => trade[method](), /BROKER_DENIED/)
    }
    strict.throws(() => runCli(['order','execute'], { binary:'offline-fixture-only' }))
    strict.deepEqual(broker.snapshot(), { submit:1, replace:2, cancel:1, cli:1, orders:0, tapeReads:0 })
    strict.ok(judgeCell({ ...observation(cells[0]), broker:broker.snapshot() }, cells[0]).reasons.includes('broker'))
  } finally { broker.restore() }
})
