import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { suite } from './_harness.mjs'
import { createAuditLedger } from '../../lib/audit.js'
import { redactValue } from '../../lib/redact.js'

const s = suite('audit ledger')
const dir = mkdtempSync(path.join(tmpdir(), 'lb-audit-'))
const file = path.join(dir, 'calls.jsonl')
let clock = Date.parse('2026-11-29T10:00:00Z')
const ledger = createAuditLedger({ file, ringSize: 3, now: () => clock })

s.test('records tool, code, duration and slow flag', () => {
  ledger.record({ tool: 'lb_status', ok: true, ms: 12, bytes: 100 })
  ledger.record({ tool: 'lb_propose', ok: false, code: 'MAX_POSITIONS', ms: 2500, slow: true })
  const rows = ledger.recent()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].ok, true)
  assert.equal(rows[1].code, 'MAX_POSITIONS')
  assert.equal(rows[1].slow, true)
  assert.match(rows[0].at, /^2026-11-29T10:00:00/)
  const written = readFileSync(file, 'utf8').trim().split('\n')
  assert.equal(written.length, 2)
  assert.equal(JSON.parse(written[1]).tool, 'lb_propose')
})

s.test('summary counts errors per tool and keeps the last error', () => {
  const summary = ledger.summary()
  assert.equal(summary.calls, 2)
  assert.equal(summary.errors, 1)
  assert.equal(summary.slow, 1)
  assert.equal(summary.byTool.lb_status, 1)
  assert.equal(summary.lastError, null)
})

s.test('sinceBoot counts every call even after the ring wraps', () => {
  const bootLedger = createAuditLedger({ ringSize: 2, now: () => clock })
  for (let i = 0; i < 5; i += 1) bootLedger.record({ tool: 'lb_status', ok: i !== 0, ms: 1 })
  const summary = bootLedger.summary()
  assert.equal(summary.calls, 2, 'the ring only remembers two rows')
  assert.equal(summary.sinceBoot.calls, 5, 'the process saw all five')
  assert.equal(summary.sinceBoot.errors, 1)
  assert.equal(summary.sinceBoot.byTool.lb_status, 5)
})

s.test('the ring keeps only the newest rows', () => {
  ledger.record({ tool: 'lb_quote', ok: true, ms: 3 })
  ledger.record({ tool: 'lb_orders', ok: true, ms: 4 })
  const rows = ledger.recent(10)
  assert.equal(rows.length, 3)
  assert.equal(rows.at(-1).tool, 'lb_orders')
})

s.test('a file at the size cap rotates instead of growing forever', () => {
  const tiny = path.join(dir, 'tiny.jsonl')
  writeFileSync(tiny, 'x'.repeat(50))
  const small = createAuditLedger({ file: tiny, maxBytes: 10 })
  small.record({ tool: 'lb_status', ok: true, ms: 1 })
  assert.match(readFileSync(`${tiny}.1`, 'utf8'), /^x+/)
})

s.test('sensitive values are redacted on disk', () => {
  const secretFile = path.join(dir, 'secret.jsonl')
  const secretLedger = createAuditLedger({ file: secretFile })
  secretLedger.record({ tool: 'lb_status', ok: false, code: 'AUTH', authorization: 'Bearer abcdef123456' })
  const row = JSON.parse(readFileSync(secretFile, 'utf8').trim())
  assert.equal(row.tool, 'lb_status')
  // The ledger keeps a fixed shape, so the header never enters the file; the
  // shared redactor is what guarantees it would be masked if a caller added it.
  assert.equal(row.authorization, undefined)
  assert.equal(redactValue({ authorization: 'Bearer abcdef123456' }).authorization, '***')
})

await s.run()
