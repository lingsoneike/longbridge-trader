// Proposal deduplication. Persistent mode uses exclusive per-key files; a crash
// leaves a claimed key blocked rather than minting another ticket. No secrets
// or raw proposal content are stored. Old keys are never auto-reclaimed.
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, openSync, writeFileSync, closeSync, fsyncSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
const DEFAULT_TTL_MS = 5 * 60_000
const hash = value => createHash('sha256').update(String(value)).digest('hex')

export function createIdempotency({ ttlMs = DEFAULT_TTL_MS, now = Date.now, directory = null } = {}) {
  const entries = new Map()
  const ttl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : DEFAULT_TTL_MS
  const fileOf = key => join(directory, `${hash(key)}.json`)
  function prune(at) {
    for (const [key, entry] of entries) if (entry.ticketId && at - entry.at > ttl) entries.delete(key)
  }
  function read(key) {
    if (!directory) return entries.get(key)
    try {
      const entry = JSON.parse(readFileSync(fileOf(key), 'utf8'))
      if (typeof entry.fingerprint !== 'string') throw new Error('invalid entry')
      return entry
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw new Error('[IDEMPOTENCY_STORAGE] 请求记录无法读取，拒绝重复提案。')
    }
  }
  function write(file, value) {
    const fd = openSync(file, 'wx', 0o600)
    try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd) } finally { closeSync(fd) }
  }
  function existing(entry, fp, id) {
    if (entry.fingerprint !== fp) return { ok: false, code: 'IDEMPOTENCY_MISMATCH', message: `clientRequestId 已用于另一笔提案（${entry.ticketId || '处理中'}）。` }
    if (!entry.ticketId) return { ok: false, code: 'IDEMPOTENCY_IN_PROGRESS', message: '此请求已领取或上次结果不明；请查询原提案，不自动重试。' }
    return { ok: true, key: id, existing: entry.ticketId, ...(entry.createdAt == null ? {} : { createdAt: entry.createdAt }) }
  }
  return {
    claim(key, fingerprint) {
      const id = String(key || '').trim()
      if (!id) return { ok: true }
      const at = now(), fp = directory ? hash(fingerprint) : fingerprint
      if (!directory) prune(at)
      const entry = read(id)
      if (entry) return existing(entry, fp, id)
      const value = { fingerprint: fp, ticketId: null, at }
      if (directory) {
        mkdirSync(directory, { recursive: true, mode: 0o700 })
        try { write(fileOf(id), value) } catch (error) {
          if (error.code === 'EEXIST') return existing(read(id), fp, id)
          throw new Error('[IDEMPOTENCY_STORAGE] 无法持久化请求领取，未创建提案。')
        }
      } else entries.set(id, value)
      return { ok: true, key: id }
    },
    remember(key, { ticketId, fingerprint, createdAt }) {
      const id = String(key || '').trim()
      if (!id) return null
      const entry = { ticketId, ...(createdAt == null ? {} : { createdAt }), fingerprint: directory ? hash(fingerprint) : fingerprint, at: now() }
      if (directory) {
        const prior = read(id)
        if (!prior || prior.fingerprint !== entry.fingerprint || (prior.ticketId && prior.ticketId !== ticketId)) throw new Error('[IDEMPOTENCY_STORAGE] 请求记录不一致。')
        const file = fileOf(id), temp = `${file}.${randomUUID()}.tmp`
        write(temp, entry)
        renameSync(temp, file)
      } else entries.set(id, entry)
      return entry
    },
    size() { return entries.size },
  }
}
