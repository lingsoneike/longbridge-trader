// Durable "ticket was burned" journal.
//
// A ticket that has been consumed or hit a price-drift guard must stay dead even
// if the process dies before the in-memory ticket table is written. The journal
// is append-only; ids whose tickets are older than the burn timestamp are
// ignored by the caller, so a reused T000001 after state loss is not blocked
// forever.

import { appendFileSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'

const COMPACT_AT_BYTES = 1024 * 1024

export function createBurnJournal(file, { now = Date.now } = {}) {
  const entries = new Map()
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try {
        const row = JSON.parse(line)
        if (!row?.id) continue
        if (row.release) entries.delete(row.id)
        else entries.set(row.id, Number(row.at) || now())
      } catch {
        // A torn line is skipped, same policy as the audit log.
      }
    }
  } catch {
    // No journal yet.
  }

  function compact() {
    try {
      if (statSync(file).size < COMPACT_AT_BYTES) return
      const tmp = `${file}.tmp-${process.pid}-${now().toString(36)}`
      const rows = [...entries].map(([id, at]) => JSON.stringify({ id, at })).join('\n')
      writeFileSync(tmp, rows ? `${rows}\n` : '', 'utf8')
      renameSync(tmp, file)
    } catch {
      // Compaction is best effort; the in-memory map stays authoritative for
      // this process and the old journal is still valid.
    }
  }

  return {
    get(id) {
      return entries.get(id)
    },
    has(id) {
      return entries.has(id)
    },
    burn(id) {
      if (entries.has(id)) return
      const at = now()
      entries.set(id, at)
      try {
        appendFileSync(file, `${JSON.stringify({ id, at })}\n`, 'utf8')
        compact()
      } catch {
        // In-memory is still enforced for this process.
      }
    },
    unburn(id) {
      entries.delete(id)
      try {
        appendFileSync(file, `${JSON.stringify({ id, release: true, at: now() })}\n`, 'utf8')
        compact()
      } catch {
        // In-memory release is enough for this process.
      }
    },
    ids() {
      return entries.keys()
    },
    get size() {
      return entries.size
    },
  }
}
