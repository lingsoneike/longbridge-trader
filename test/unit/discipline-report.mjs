import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { suite } from './_harness.mjs'

const s = suite('discipline-report')
const script = path.resolve(import.meta.dirname, '../../scripts/discipline-report.mjs')

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'discipline-'))
  // Anchor on local noon: the report buckets by local calendar day, so a
  // "now minus N hours" fixture falls into yesterday right after midnight.
  const day = new Date()
  day.setHours(12, 0, 0, 0)
  const stamp = (hoursAgo) => new Date(day.getTime() - hoursAgo * 3600_000).toISOString()
  const rows = [
    { ts: stamp(3), event: 'ticket.proposed', ticketId: 'T1', pipeline: 'PL000010', role: 'short',
      request: { symbol: '700.HK', side: 'Buy', notional: 10000 }, thesisChars: 60, stopPrice: 350, targetPrice: 420 },
    { ts: stamp(2), event: 'ticket.reviewed', ticketId: 'T1', approved: true, code: null },
    { ts: stamp(1), event: 'ticket.executed', ticketId: 'T1', orderId: 'O1' },
    { ts: stamp(3), event: 'ticket.proposed', ticketId: 'T2', pipeline: 'PL000010', role: 'short',
      request: { symbol: '9988.HK', side: 'Buy', notional: 99000 }, thesisChars: 10, stopPrice: null, targetPrice: null },
    { ts: stamp(2), event: 'ticket.reviewed', ticketId: 'T2', approved: false, code: 'CONFIDENCE_BELOW_MIN' },
  ]
  fs.writeFileSync(path.join(dir, 'audit.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'pipelines.json'), JSON.stringify({
    items: [{ id: 'PL000010', caps: { maxNotional: 50000 } }],
  }))
  fs.writeFileSync(path.join(dir, 'crews.json'), JSON.stringify({
    items: [{ id: 'CR000006', pipeline: 'PL000010', enabled: true }],
  }))
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ tickets: [] }))
  return dir
}

function run(dir, args = []) {
  const out = spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, LONGBRIDGE_TRADER_DIR: dir },
    encoding: 'utf8',
  })
  assert.equal(out.status, 0, out.stderr)
  return out.stdout
}

s.test('today\'s markdown scores discipline from the audit rows', () => {
  const dir = fixture()
  const stdout = run(dir, ['--days', '1'])
  assert.match(stdout, /交易纪律日报/)
  assert.match(stdout, /PL000010/)
  // One executed ticket: stop 30 + target 15 + thesis 15 + no evidence 0 + under cap 25 = 85.
  assert.match(stdout, /\| 85 \|/)
  assert.match(stdout, /CONFIDENCE_BELOW_MIN×1/)
  assert.ok(fs.existsSync(path.join(dir, 'discipline', 'teams.json')))
})

s.test('an uninstrumented historical row is not accused', () => {
  const dir = fixture()
  const noon = new Date()
  noon.setHours(12, 0, 0, 0)
  const old = { ts: new Date(noon.getTime() - 3600_000).toISOString(), event: 'ticket.proposed', ticketId: 'T3',
    request: { symbol: '0941.HK', side: 'Buy', notional: 5000 }, pipeline: 'PL000010' }
  fs.appendFileSync(path.join(dir, 'audit.jsonl'), JSON.stringify(old) + '\n')
  fs.appendFileSync(path.join(dir, 'audit.jsonl'), JSON.stringify({ ts: old.ts, event: 'ticket.reviewed', ticketId: 'T3', approved: true }) + '\n')
  fs.appendFileSync(path.join(dir, 'audit.jsonl'), JSON.stringify({ ts: old.ts, event: 'ticket.executed', ticketId: 'T3', orderId: 'O3' }) + '\n')
  const stdout = run(dir, ['--days', '1'])
  // T3 has no thesisChars/stopPrice, so it must not be scored as a zero-discipline execution.
  assert.doesNotMatch(stdout, /T3 0941\.HK 理由过短/)
  assert.doesNotMatch(stdout, /T3 0941\.HK 执行时没有止损价/)
  const parsed = JSON.parse(run(dir, ['--days', '1', '--json']))
  assert.equal(parsed.days[0].executed, 2)
  assert.equal(parsed.days[0].pipelines[0].instrumented, 1)
})

s.test('--json prints the machine summary and a teams roster', () => {
  const dir = fixture()
  const stdout = run(dir, ['--days', '1', '--json'])
  const parsed = JSON.parse(stdout)
  assert.equal(parsed.days.length, 1)
  assert.equal(parsed.days[0].executed, 1)
  assert.equal(parsed.teams[0].id ?? parsed.teams[0].crew, 'CR000006')
  assert.equal(parsed.days[0].pipelines[0].disciplineScore, 85)
})

await s.run()
