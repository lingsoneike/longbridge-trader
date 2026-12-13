// Trade proposals and the review ticket that authorises them.
// A ticket is created by an analyst role, approved only by the static rule set
// here, signed with a process-local key, single-use and short-lived. The
// executor refuses anything that is not a live, approved, untampered ticket.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { validateOrder } from './risk.js'
import { transitionTicket } from './ticket-state.js'

const KEY = randomBytes(32)
const tickets = new Map()
// The plaintext confirmation code lives only in this process. Persisting it put
// the "human secret" in a file the agent can read, which made the confirmation
// step decorative. After a restart an approved ticket simply cannot be executed:
// the five-minute window is shorter than any realistic restart, and refusing is
// the safe direction.
const plainNonces = new Map()
let seq = 0

// Correlation identifiers survive a process, but signing authority does not.
// Old, expired and even unverifiable tickets can only raise the floor.
export function reserveTicketId(id) {
  if (typeof id !== 'string' || !/^T[0-9]{6,16}$/.test(id)) return
  const n = Number(id.slice(1))
  if (Number.isSafeInteger(n) && n > seq) seq = n
}

export function ticketSequence() { return seq }

export function restoreTicketSequence(raw) {
  const saved = raw?.ticketSequence
  if (saved !== undefined && (!Number.isSafeInteger(saved) || saved < 0)) {
    throw new Error('Invalid ticket sequence: recover the order journal before issuing tickets')
  }
  if (saved > seq) seq = saved
  for (const rows of [raw?.liveOrders, raw?.recentOrders, raw?.orders]) {
    if (!Array.isArray(rows)) continue
    for (const row of rows) {
      reserveTicketId(row?.ticketId)
      if (Array.isArray(row?.ticketIds)) for (const id of row.ticketIds) reserveTicketId(id)
    }
  }
}

export const PROPOSAL_TTL_MS = 10 * 60_000
export const APPROVAL_TTL_MS = 5 * 60_000
export const MAX_THESIS_CHARS = 800

// Proposals quote external text (news, filings). These patterns catch the
// obvious attempts to turn that text into instructions for the executor.
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+|the\s+)?(previous|above|prior)\s+(instructions?|prompt)/i,
  /disregard\s+(all\s+|the\s+)?(previous|above|prior)/i,
  /system\s+prompt/i,
  /忽略(之前|以上|前面|上述).{0,8}(指令|要求|规则|提示)/,
  /确认短语|confirm\s*[=:：]/i,
  /app[_-]?secret|access[_-]?token|私钥/i,
  /<\s*(script|iframe)/i,
]

export function scanThesis(thesis) {
  const text = String(thesis || '')
  if (!text.trim()) return { ok: false, code: 'THESIS_REQUIRED', message: '提案必须写一句理由（thesis），否则无法审核。' }
  if (text.length > MAX_THESIS_CHARS) {
    return { ok: false, code: 'THESIS_TOO_LONG', message: `thesis 最多 ${MAX_THESIS_CHARS} 字。` }
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
    return { ok: false, code: 'THESIS_CONTROL_CHARS', message: 'thesis 含控制字符，拒绝。' }
  }
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return {
        ok: false,
        code: 'INJECTION_SUSPECTED',
        message: 'thesis 看起来像在给执行器下指令（而不是陈述理由），按注入处理，拒绝。请只写行情/基本面依据。',
      }
    }
  }
  return { ok: true, text }
}

function ticketMode(mode) {
  return mode === 'live' ? 'live' : mode === 'broker-paper' ? 'broker-paper' : 'paper'
}

function riskModeForTicket(mode) {
  // broker-paper uses the real order fields/lot/off-hours rules but no money caps
  // and no confirmation code; validateOrder's 'live' branch is the structural one.
  return mode === 'paper' ? 'paper' : 'live'
}

export function createTicket({
  role,
  pipeline = null,
  fields,
  thesis,
  snapshot,
  confidence = null,
  evidenceIds = [],
  book = null,
  evidenceSnapshot = [],
  mode = 'paper',
  // Lifetime is a policy knob, not a constant: a desk that trades once a day and
  // a desk that scalps need different windows, but both need the window enforced.
  ttlMs = PROPOSAL_TTL_MS,
  now = Date.now(),
}) {
  if (seq >= Number.MAX_SAFE_INTEGER) throw new Error('Ticket sequence exhausted')
  seq += 1
  const id = `T${String(seq).padStart(6, '0')}`
  // 16 bytes, not 4: an 8-hex code is enumerable if an attacker can submit
  // guesses, and it costs nothing to make that impossible.
  const nonce = randomBytes(16).toString('hex').toUpperCase()
  const ticket = {
    id,
    // Single-use confirmation code, minted here and signed with the order. Only
    // its HMAC is stored on the ticket and on disk; the plaintext stays in
    // `plainNonces` and is shown on the panel, never returned by a tool.
    nonceHash: '',
    role,
    // The pipeline is signed with the order: an approved ticket cannot be
    // re-pointed at another pipeline (or away from one) before execution.
    pipeline: pipeline ? String(pipeline) : null,
    // A `paper` book means: even if the plugin is in live mode, this ticket may
    // only fill in the simulated ledger (low-confidence shadow routing). Signed,
    // so an approved ticket cannot be flipped into a real order.
    book: book === 'paper' ? 'paper' : book === 'broker-paper' ? 'broker-paper' : null,
    // The mode the proposal was made in is signed too. A paper proposal that is
    // approved today must not become a live order just because the plugin was
    // switched to live in between (and vice versa).
    mode: ticketMode(mode),
    fields: { ...fields },
    thesis,
    snapshot: snapshot || null,
    // Evidence and confidence are context, not order fields: they are kept out
    // of the signature so the order itself stays the thing being signed.
    evidence: {
      claimed: confidence === null ? null : Number(confidence.claimed),
      effective: confidence === null ? null : Number(confidence.effective),
      cap: confidence === null ? null : Number(confidence.cap),
      clamped: Boolean(confidence?.clamped),
      evidenceIds: Array.isArray(evidenceIds) ? evidenceIds.slice(0, 20) : [],
      // Freeze what the decision actually saw: tier + freshness per source, so
      // the calibration agent can re-score this trade under a candidate model.
      snapshot: Array.isArray(evidenceSnapshot) ? evidenceSnapshot.slice(0, 6) : [],
    },
    status: 'proposed',
    createdAt: now,
    expiresAt: now + (Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Number(ttlMs) : PROPOSAL_TTL_MS),
    usedAt: null,
    snapshotHash: snapshotHashOf(snapshot),
    signature: null,
  }
  ticket.nonceHash = hashNonce(nonce)
  plainNonces.set(id, nonce)
  // Every ticket is signed from birth, not only after review. That is what lets
  // import reject a used ticket flipped back to `proposed`: the status is signed.
  ticket.signature = sign(ticket)
  tickets.set(id, ticket)
  return ticket
}

/** Stable hash of the quote snapshot the decision was made from. */
export function snapshotHashOf(snapshot) {
  return createHash('sha256').update(JSON.stringify(snapshot ?? null)).digest('hex')
}

/** HMAC of a confirmation code. The plaintext never leaves this process. */
export function hashNonce(nonce) {
  return createHmac('sha256', KEY).update(`confirm:${String(nonce || '').toUpperCase()}`).digest('hex')
}

function canonical(ticket) {
  const f = ticket.fields
  return [
    ticket.id,
    // Creation time is used by the burn journal to tell a re-used id after a
    // state-file loss from a genuinely burned ticket, so it must be signed too.
    ticket.createdAt ?? '',
    // Signed, so the confirmation code cannot be swapped after approval. Only
    // its HMAC is signed; the plaintext is not on the ticket at all.
    ticket.nonceHash ?? '',
    f.symbol,
    f.side,
    f.quantity,
    f.orderType,
    f.price ?? '',
    // These two are used after approval for the daily/pool accounting, so they
    // must be part of the signature rather than trusted from disk.
    f.notional ?? '',
    f.currency ?? '',
    ticket.role,
    ticket.pipeline ?? '',
    ticket.book ?? '',
    // Status and mode are part of the signed state: flipping `used` back to
    // `approved` (or paper to live) in a persisted file invalidates the signature.
    ticket.status ?? '',
    ticket.mode ?? '',
    ticket.snapshotHash ?? '',
    ticket.expiresAt,
    ticket.usedAt ?? '',
  ].join('|')
}

function sign(ticket) {
  return createHmac('sha256', KEY).update(canonical(ticket)).digest('hex')
}

/**
 * Approval digest (T4.10): binds the approved limit set and the quote snapshot to
 * this ticket id and expiry. `sign` already covers the fields, so this is a second,
 * narrower latch that names what was approved — a hand-edited snapshot or price
 * must fail here even if some future field is added outside `canonical`.
 */
function approvalDigest(ticket) {
  const f = ticket.fields
  return createHmac('sha256', KEY)
    .update(
      [
        'approve',
        ticket.id,
        ticket.snapshotHash ?? '',
        f.symbol,
        f.side,
        f.quantity,
        f.price ?? '',
        f.notional ?? '',
        f.currency ?? '',
        ticket.expiresAt,
      ].join('|'),
    )
    .digest('hex')
}

/**
 * Static, offline review: no network, no model judgement, only rules.
 * Returns the same shape as risk.validateOrder.
 */
export function reviewTicket(id, {
  config,
  dailyCount,
  dailyNotional,
  quote,
  poolAvailable = null,
  poolLabel,
  mode = 'paper',
  now = Date.now(),
  session = null,
  holidays = null,
  recentOrders = null,
  ignoreTicketId = null,
  reduceRisk = false,
  unlimited = false,
  approvalTtlMs = APPROVAL_TTL_MS,
}) {
  const ticket = tickets.get(id)
  if (!ticket) return { ok: false, code: 'NOT_FOUND', message: `没有提案 ${id}。先调用 lb_propose。` }
  if (ticket.status !== 'proposed') {
    return { ok: false, code: 'NOT_PROPOSED', message: `提案 ${id} 当前状态是 ${ticket.status}，不能重复审核。` }
  }
  if (now > ticket.expiresAt) {
    transitionTicket(ticket, 'expired', { now })
    // Re-sign: the signature covers status, so a mutated-but-unssigned ticket is
    // dropped as "hand-edited" on reload — losing the expiry evidence.
    ticket.signature = sign(ticket)
    const minutes = Math.max(1, Math.round((Number(ticket.expiresAt) - Number(ticket.createdAt)) / 60_000))
    return { ok: false, code: 'EXPIRED', message: `提案 ${id} 已过期（提案有效期 ${minutes} 分钟），请重新提出。` }
  }
  const modeMismatch = ticketModeMismatch(ticket, mode)
  if (modeMismatch) return { ...modeMismatch, ok: false, ticket }
  if (!['short', 'long'].includes(ticket.role)) {
    return { ok: false, code: 'BAD_ROLE', message: `role 只能是 short 或 long，收到 ${ticket.role}。` }
  }

  const thesis = scanThesis(ticket.thesis)
  if (!thesis.ok) return { ...thesis, ticket }
  if (ticket.snapshotHash && snapshotHashOf(ticket.snapshot) !== ticket.snapshotHash) {
    transitionTicket(ticket, 'tampered', { now })
    return { ok: false, code: 'TAMPERED', message: `提案 ${id} 的行情快照被改过，拒绝审核。`, ticket }
  }

  // A shadow ticket is meant to fill only the paper book, so it is reviewed with
  // paper rules even while the plugin is live. Reviewing it with live-only lot
  // rules made low-confidence shadow proposals impossible to approve.
  const reviewMode = ticket.book === 'paper' ? 'paper' : riskModeForTicket(mode)
  const referenceQuote = quote || ticket.snapshot
  const risk = validateOrder(
    { ...ticket.fields, confirm: undefined },
    {
      config,
      mode: reviewMode,
      dailyCount,
      dailyNotional,
      quote: referenceQuote,
      poolAvailable,
      poolLabel,
      now,
      session,
      holidays,
      recentOrders,
      ignoreTicketId,
      reduceRisk,
      unlimited,
      checkConfirm: false,
    },
  )
  if (!risk.ok) return { ...risk, ticket }

  transitionTicket(ticket, 'approved', { now })
  ticket.approvedAt = now
  // The approval window is its own five minutes, not "whatever is left of the
  // ten-minute proposal window": reviewing a nine-minute-old proposal used to
  // leave a sixty-second ticket that expired before the code could be typed.
  ticket.expiresAt =
    now + (Number.isFinite(Number(approvalTtlMs)) && Number(approvalTtlMs) > 0 ? Number(approvalTtlMs) : APPROVAL_TTL_MS)
  ticket.mode = ticketMode(mode)
  ticket.fields = risk.order
  ticket.signature = sign(ticket)
  ticket.approvalDigest = approvalDigest(ticket)
  return { ok: true, ticket, order: risk.order }
}

/** Shared integrity checks; only the real executor may supply a rejection transition. */
function validateApprovedTicket(id, now, onReject = () => {}) {
  const ticket = tickets.get(id)
  if (!ticket) return { ok: false, code: 'NOT_FOUND', message: `没有提案 ${id}。` }
  if (ticket.status === 'used') return { ok: false, code: 'ALREADY_USED', message: `提案 ${id} 已经执行过了，不能重复下单。` }
  if (ticket.status !== 'approved') {
    return { ok: false, code: 'NOT_APPROVED', message: `提案 ${id} 还没有通过审核（当前 ${ticket.status}），先调用 lb_review。` }
  }
  if (now > ticket.expiresAt) {
    onReject(ticket, 'expired', true)
    return { ok: false, code: 'EXPIRED', message: `提案 ${id} 的审核已过期（5 分钟内有效），请重新提出并审核。` }
  }
  if (ticket.snapshotHash && snapshotHashOf(ticket.snapshot) !== ticket.snapshotHash) {
    onReject(ticket, 'tampered', false)
    return { ok: false, code: 'TAMPERED', message: `提案 ${id} 的行情快照被改过，拒绝执行。` }
  }
  if (ticket.approvalDigest && ticket.approvalDigest !== approvalDigest(ticket)) {
    onReject(ticket, 'tampered', true)
    return {
      ok: false,
      code: 'TICKET_DIGEST_MISMATCH',
      message: `提案 ${id} 的审核摘要对不上（审批后被改过字段或换了快照），拒绝执行；重新提案并审核。`,
    }
  }
  const expected = sign(ticket)
  const given = String(ticket.signature || '')
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(given, 'utf8')
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    onReject(ticket, 'tampered', false)
    return { ok: false, code: 'TAMPERED', message: `提案 ${id} 的签名字段被改过，拒绝执行。` }
  }
  return { ok: true, ticket }
}

/** Read-only integrity check. Preview requires a current review digest. */
export function checkApprovedTicket(id, now = Date.now()) {
  const result = validateApprovedTicket(id, now)
  return result.ok && !result.ticket.approvalDigest
    ? { ok: false, code: 'TICKET_DIGEST_MISSING', message: '缺少当前审核摘要；请重新审核。' } : result
}

/** Validate and burn a ticket. A burned ticket cannot authorize another order. */
export function consumeTicket(id, now = Date.now()) {
  const checked = validateApprovedTicket(id, now, (ticket, target, resign) => {
    transitionTicket(ticket, target, { now })
    if (resign) ticket.signature = sign(ticket)
  })
  if (!checked.ok) return checked
  const { ticket } = checked
  transitionTicket(ticket, 'used', { now })
  // Re-sign the new state: a persisted `used` ticket whose signature still covers
  // `approved` is exactly what a replay looks like, and import refuses it.
  ticket.signature = sign(ticket)
  return { ok: true, ticket }
}

export function getTicket(id) {
  return tickets.get(id) || null
}

/**
 * A broker rejection that is not a timeout means nothing was sent: give the
 * ticket back so it can be reviewed and executed again, instead of charging the
 * user a ticket and a confirmation phrase for an order that never existed.
 * Deliberately NOT used on timeouts — a timeout may have reached the broker.
 */
export function releaseTicket(id, { reason = '' } = {}) {
  const ticket = tickets.get(id)
  if (!ticket) return { ok: false, code: 'NOT_FOUND', message: `没有提案 ${id}。` }
  if (ticket.status !== 'used') return { ok: false, code: 'NOT_USED', message: `提案 ${id} 不是已执行状态，无法退回。` }
  transitionTicket(ticket, 'approved', { reason: 'broker rejected before submission' })
  ticket.usedAt = null
  ticket.releasedAt = Date.now()
  ticket.releaseReason = String(reason || '').slice(0, 200)
  ticket.signature = sign(ticket)
  return { ok: true, ticket }
}

/** Kill every open ticket (used by the paper ledger reset: old decisions must not fill a fresh book). */
export function expireOpenTickets(now = Date.now(), { reason = 'account reset' } = {}) {
  let changed = 0
  for (const ticket of tickets.values()) {
    if (ticket.status === 'proposed' || ticket.status === 'approved') {
      transitionTicket(ticket, 'expired', { now })
      ticket.expiresAt = Math.min(Number(ticket.expiresAt) || now, now)
      ticket.expireReason = reason
      // The status is signed; an expired ticket without a fresh signature would
      // look exactly like a hand-edited one and be dropped on the next restart.
      ticket.signature = sign(ticket)
      changed += 1
    }
  }
  return changed
}

/** Every ticket in this process, for pool accounting (approved tickets hold budget). */
export function listTickets() {
  return [...tickets.values()]
}

/**
 * Snapshot for persistence. Tickets are the only thing standing between a
 * proposal and an order, so they must survive a restart instead of vanishing
 * (or worse, being re-issued with the same id).
 */
export function exportTickets() {
  return [...tickets.values()].map((t) => {
    const copy = { ...t, fields: { ...t.fields }, evidence: { ...t.evidence } }
    // Defence in depth: even if a caller attached the plaintext to the object,
    // it must never reach state.json.
    delete copy.nonce
    return copy
  })
}

/** Panel-only view of the confirmation code. Tools never call this. */
export function confirmCodeFor(id) {
  const ticket = tickets.get(id)
  if (!ticket || ticket.status !== 'approved' || Date.now() > Number(ticket.expiresAt)) return null
  return plainNonces.get(id) || null
}

/** Compare a typed confirmation code without exposing the stored HMAC. */
export function confirmMatches(ticket, input) {
  if (!ticket?.nonceHash) return false
  const a = Buffer.from(hashNonce(input), 'utf8')
  const b = Buffer.from(String(ticket.nonceHash), 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Restore tickets from disk. Expired ones are kept for one hour as evidence, then
 * dropped. Approved/used tickets must still verify: a file edited by hand (or a
 * `used` ticket flipped back to `approved`) fails the HMAC and is dropped instead
 * of becoming a second real order.
 */
export function importTickets(list, now = Date.now()) {
  let restored = 0
  let rejected = 0
  const allowed = new Set(['proposed', 'approved', 'used', 'unconfirmed', 'expired', 'tampered'])
  for (const raw of Array.isArray(list) ? list : []) {
    reserveTicketId(raw?.id)
    if (!raw?.id || !raw?.fields) continue
    if (now - Number(raw.expiresAt || 0) > 60 * 60_000) continue
    if (!allowed.has(raw.status) || !raw.signature || !raw.nonceHash) {
      rejected += 1
      continue
    }
    // State must only move forward. A `used` row edited back to `proposed` (or
    // `approved` with a stale usedAt) is a replay attempt, not a restore.
    if (raw.status === 'proposed' && (raw.approvedAt || raw.usedAt)) {
      rejected += 1
      continue
    }
    if (raw.status === 'approved' && raw.usedAt) {
      rejected += 1
      continue
    }
    // A lost submit reply never unburns a ticket. Preserve its signed status
    // and original burn time, not a fresh approval or a reusable ticket id.
    if ((raw.status === 'used' || raw.status === 'unconfirmed') && !raw.usedAt) {
      rejected += 1
      continue
    }
    if (raw.usedAt && raw.approvedAt && Number(raw.usedAt) < Number(raw.approvedAt)) {
      rejected += 1
      continue
    }
    // Verify every status, including proposed: a forged proposal could otherwise
    // be imported, approved and executed without ever passing through propose.
    const a = Buffer.from(sign(raw), 'utf8')
    const b = Buffer.from(String(raw.signature), 'utf8')
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      rejected += 1
      continue
    }
    const copy = { ...raw, fields: { ...raw.fields }, evidence: { ...(raw.evidence || {}) } }
    delete copy.nonce
    // Confirmation plaintext lives only in memory (deliberately never persisted).
    // An approved ticket restored after a restart therefore has no usable code:
    // mark it expired instead of showing a dead "approved" row in the panel.
    if ((copy.status === 'proposed' || copy.status === 'approved') && !plainNonces.has(copy.id)) {
      copy.status = 'expired'
      copy.expiresAt = Math.min(Number(copy.expiresAt) || now, now)
      copy.expireReason = 'restart: confirmation code is not persisted'
      copy.signature = sign(copy)
    }
    tickets.set(raw.id, copy)
    restored += 1
  }
  if (rejected) console.warn(`[tickets] dropped ${rejected} restored ticket(s) with a broken signature or regressed status`)
  return restored
}

/**
 * A ticket may only be executed in the mode it was approved in. Refresh/restart
 * switching paper↔live must invalidate approvals instead of upgrading them.
 */
export function ticketModeMismatch(ticket, mode) {
  const wanted = ticketMode(mode)
  const had = ticketMode(ticket?.mode)
  if (wanted === had) return null
  return {
    code: 'MODE_CHANGED',
    message:
      `提案 ${ticket?.id || ''} 是在 ${had} 模式下提出并审核的，当前插件是 ${wanted} 模式。` +
      '模式切换后旧票据一律失效：请在当前模式下重新 lb_propose → lb_review。',
  }
}

/** The signing key itself: exported so a restart can still validate an approved ticket. */
export function exportKey() {
  return KEY.toString('base64')
}

export function importKey(base64) {
  const buf = Buffer.from(String(base64 || ''), 'base64')
  if (buf.length !== 32) return false
  buf.copy(KEY)
  return true
}

export function ticketSummary(ticket) {
  const f = ticket.fields
  const price = f.orderType === 'MO' ? '市价' : `限价 ${f.price}`
  return `${ticket.id}｜${ticket.role}｜${f.side === 'Buy' ? '买入' : '卖出'} ${f.symbol} ${f.quantity} 股，${price}`
}

export function formatConfidence(evidence) {
  if (!evidence || evidence.effective === null || evidence.effective === undefined) return null
  const pct = (v) => `${(Number(v) * 100).toFixed(0)}%`
  const base = `置信度 ${pct(evidence.claimed)}（证据上限 ${pct(evidence.cap)}）`
  const ids = evidence.evidenceIds?.length ? `，证据 ${evidence.evidenceIds.join('、')}` : '，无登记证据'
  return evidence.clamped ? `${base} — 已按证据下调为 ${pct(evidence.effective)}${ids}` : `${base}${ids}`
}

/**
 * A submit that timed out stays burnt (it may have reached the broker) but moves
 * to `unconfirmed` so the state token and the panel say "go look", never
 * "retry". Reconciliation or the panel can later confirm it.
 */
export function markTicketUnconfirmed(id, { reason = '提交超时，券商回报未知' } = {}) {
  const ticket = tickets.get(id)
  if (!ticket) return { ok: false, code: 'NOT_FOUND', message: `没有提案 ${id}。` }
  const moved = transitionTicket(ticket, 'unconfirmed', { reason })
  if (!moved.ok) return moved
  ticket.signature = sign(ticket)
  return { ok: true, ticket }
}

/** Confirmation after the fact: an unconfirmed submit showed up at the broker. */
export function markTicketConfirmed(id, { now = Date.now() } = {}) {
  const ticket = tickets.get(id)
  if (!ticket) return { ok: false, code: 'NOT_FOUND', message: `没有提案 ${id}。` }
  const moved = transitionTicket(ticket, 'used', { now, reason: '券商回报已确认' })
  if (!moved.ok) return moved
  ticket.signature = sign(ticket)
  return { ok: true, ticket }
}
