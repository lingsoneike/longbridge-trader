import { createHash } from 'node:crypto'

// A correlation boundary, never an operator binding or a broker account id.
// Even a token renewal for the same person must not adopt earlier rows.
export function paperJournalRef(creds) {
  const parts = [creds?.appKey, creds?.appSecret, creds?.accessToken]
  if (!parts.every(value => typeof value === 'string' && value.trim())) return null
  return createHash('sha256').update(JSON.stringify(['paper-journal-v1', ...parts])).digest('hex')
}

export function journalScope(intents, venue, paperRef) {
  const rows = []
  let unverified = 0
  const valid = typeof paperRef === 'string' && /^[a-f0-9]{64}$/.test(paperRef)
  for (const row of intents || []) {
    if (!row || (venue && (row.venue || 'live') !== venue)) continue
    if (row.venue !== 'broker-paper' || (venue === 'broker-paper' && valid && row.paperRef === paperRef)) rows.push(row)
    else if (!['filled', 'settled', 'rejected'].includes(row.state)) unverified++
  }
  return { rows, unverified }
}
