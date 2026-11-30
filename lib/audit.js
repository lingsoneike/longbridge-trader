// Tool-call audit ledger (T3.1/T3.2/T3.3/T3.6).
//
// The existing `audit()` calls record business events. This ledger answers a
// different question: which tool did the model call, did it fail, how slow was
// it, and what happened in the last few calls? It is bounded twice — a 500-row
// ring in memory and a 2 MB JSONL file that rotates — so it cannot grow forever.
import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs'
import { redactValue } from './redact.js'

const MAX_BYTES = 2 * 1024 * 1024
const RING = 500

export function createAuditLedger({ file = '', maxBytes = MAX_BYTES, ringSize = RING, now = Date.now } = {}) {
  const ring = []
  const sinceBoot = { calls: 0, errors: 0, slow: 0, byTool: {} }
  let written = 0
  let lastError = null
  // Monotonic cursor: an agent polling events can pass the last seq back as
  // `since` and never miss or repeat a row, even across same-millisecond calls.
  let seq = 0

  function rotateIfNeeded() {
    if (!file) return
    try {
      if (existsSync(file) && statSync(file).size >= maxBytes) {
        renameSync(file, `${file}.1`)
      }
    } catch (error) {
      lastError = String(error?.message || error)
    }
  }

  function record(entry = {}) {
    const row = {
      seq: ++seq,
      at: new Date(now()).toISOString(),
      tool: String(entry.tool || 'unknown'),
      group: entry.group || null,
      ok: entry.ok !== false,
      code: entry.code || null,
      ms: Number.isFinite(Number(entry.ms)) ? Math.round(Number(entry.ms)) : null,
      mode: entry.mode || null,
      pipelineId: entry.pipelineId || null,
      bytes: Number.isFinite(Number(entry.bytes)) ? Math.round(Number(entry.bytes)) : null,
      slow: Boolean(entry.slow) || (Number.isFinite(Number(entry.ms)) && Number(entry.ms) > 2000),
    }
    ring.push(row)
    if (ring.length > ringSize) ring.splice(0, ring.length - ringSize)
    // The ring answers "what happened recently"; this answers "what has this
    // process done since it started". They differ after 500 calls, which is
    // exactly when an operator asks why the error count looks small.
    sinceBoot.calls += 1
    if (!row.ok) sinceBoot.errors += 1
    if (row.slow) sinceBoot.slow += 1
    sinceBoot.byTool[row.tool] = (sinceBoot.byTool[row.tool] || 0) + 1
    if (!file) return row
    try {
      rotateIfNeeded()
      appendFileSync(file, `${JSON.stringify(redactValue(row))}\n`, 'utf8')
      written += 1
    } catch (error) {
      lastError = String(error?.message || error)
    }
    return row
  }

  function recent(n = 5) {
    return ring.slice(-Math.max(0, Math.min(Number(n) || 5, ringSize)))
  }

  function counters() {
    const byTool = {}
    let errors = 0
    let slow = 0
    for (const row of ring) {
      byTool[row.tool] = (byTool[row.tool] || 0) + 1
      if (!row.ok) errors += 1
      if (row.slow) slow += 1
    }
    return { calls: ring.length, errors, slow, byTool }
  }

  function summary() {
    const c = counters()
    return {
      ...c,
      sinceBoot: { ...sinceBoot, byTool: { ...sinceBoot.byTool } },
      recent: recent(5),
      slowLast: recent(500).filter((row) => row.slow).length,
      lastError,
      file: file || null,
      written,
    }
  }

  return { record, recent, counters, summary }
}
