// Crews: one agent team per pipeline.
//
// The human opens a pipeline with money + a direction, then opens a crew for it.
// The crew owns exactly one pipeline. Its token is the only thing that lets an
// agent team trade that pipeline, and the token cannot be pointed at another
// pipeline: the plugin resolves the pipeline from the crew, never from the call.
//
// This is deliberately not a permissions system for the human. The human can
// always act on a pipeline directly. The crew token exists so that several
// teams can run side by side in one conversation without mixing books.

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

import { capitalText, capsText, describeDirection } from './pipelines.js'

// Unique temp names: two concurrent saves in the same process must not share a tmp file.
let tmpCounter = 0

export const CREW_VERSION = 1
// One crew per pipeline, so this is the pipeline cap, not a separate pool of slots.
export const MAX_CREWS = 12
export const MAX_CREW_NAME = 40
export const TOKEN_LENGTH = 12

export const CREW_ROLES = [
  // The four hats a pipeline team wears. They are prompt sections, not tools:
  // the lead spawns one subagent per hat (or runs them in sequence) inside the
  // same session, and every one of them carries the same crew token.
  {
    id: 'research',
    label: '方向研究员',
    brief:
      '定标的：用 lb_quote 看价格、lb_evidence 登记你查到的信息来源（一条来源一个条目，附出处链接与日期），' +
      '再用 lb_brief 看行情/持仓。研究完成时，把建议标的清单（代码 + 一句话理由）交给主 agent：' +
      '白名单由人写进管线（面板，或人自己确认的 lb_pipeline action=update confirm="UPDATE"）。' +
      '团队凭证只能下单，不能改白名单——没写进白名单的标的会被 DIRECTION_BLOCKED 拒绝。不要为了凑数把不熟的标的写进去。',
  },
  {
    id: 'trader',
    label: '交易员',
    brief:
      '下单提案：每一笔都调 lb_propose，必须带 pipeline=<本管线>、crew=<凭证>、confidence（你的申报置信度，0.6~1）、' +
      'evidenceIds（研究阶段登记的编号）。置信度会被证据强度封顶，报 95% 而证据只值 70% 时会自动下调，' +
      '所以宁可信证据而不是信叙事。数量与价格要在资金、单笔上限、白名单之内。提交后用 lb_review 看审核结论。',
  },
  {
    id: 'reviewer',
    label: '风控审核',
    brief:
      '审这张票：lb_review <票据号> 会核对签名、过期、资金池额度、管线白名单与上限。' +
      '你只负责判断「这张票和团队的研究结论是否一致」，不一致就把理由写清楚并要求重提，不要自己改票据（改了签名就对不上）。' +
      '注意：审核是静态规则，不是独立否决权——所以结论要明确写出「执行 / 不执行」，执行者按你的结论行事。' +
      '永远不要建议绕过 confirm 短语或取消审计。',
  },
  {
    id: 'runner',
    label: '执行与巡检',
    brief:
      '执行与跟踪：审核通过后调 lb_execute_ticket。每天收盘后调 lb_guard（看止损/止盈/持有到期）、' +
      'lb_rebalance plan（看这条线相对目标权重漂了多少）、lb_performance（本管线的成交与盈亏）、' +
      'lb_outlook（预判账本）。你只报告，不要自己 apply——平仓与再平衡要人点头。',
  },
]

const ROLE_IDS = CREW_ROLES.map((role) => role.id)

function bad(code, message) {
  return { ok: false, code, message }
}

export function newToken() {
  return crypto.randomBytes(TOKEN_LENGTH / 2).toString('hex').toUpperCase()
}

export function defaultCrews() {
  // `nextSeq` is the number to hand out next; `seq` stays as the last issued id
  // so older state files keep loading unchanged.
  return { version: CREW_VERSION, seq: 0, nextSeq: 1, items: [] }
}

export function crewsOf(state) {
  return Array.isArray(state?.items) ? state.items : []
}

export function crewById(state, id) {
  const wanted = String(id || '').trim().toUpperCase()
  if (!wanted) return null
  return crewsOf(state).find((crew) => crew.id.toUpperCase() === wanted) || null
}

export function crewForPipeline(state, pipelineId) {
  const wanted = String(pipelineId || '').trim().toUpperCase()
  if (!wanted) return null
  return crewsOf(state).find((crew) => crew.pipeline === wanted) || null
}

export function crewByToken(state, token) {
  const wanted = String(token || '').trim().toUpperCase()
  if (!wanted) return null
  return crewsOf(state).find((crew) => String(crew.token || '').toUpperCase() === wanted) || null
}

function safeName(raw, fallback) {
  const name = String(raw || '').trim()
  if (!name) return fallback
  return name.slice(0, MAX_CREW_NAME)
}

/**
 * One crew per pipeline. Re-opening a closed team mints a NEW token: a token that
 * was handed out before the team was closed must not come back to life.
 */
export function openCrew(state, { pipeline, name } = {}, { now = Date.now(), allowReopen = false } = {}) {
  const pipelineId = String(pipeline || '').trim().toUpperCase()
  if (!pipelineId) return bad('BAD_PIPELINE', '要说清是给哪条管线开团队。')
  const existing = crewForPipeline(state, pipelineId)
  if (existing) {
    if (!existing.enabled) {
      // Closing a team is a kill switch. A tool caller must not be able to undo
      // it; only the panel passes allowReopen.
      if (!allowReopen) {
        return bad('CREW_CLOSED', '这个团队已经关闭；重新开团队只能在面板里由人操作。')
      }
      existing.enabled = true
      existing.token = newToken()
      existing.updatedAt = new Date(now).toISOString()
      return { ok: true, crew: existing, created: false, reopened: true, rotated: true }
    }
    return { ok: true, crew: existing, created: false, reopened: false, rotated: false }
  }
  if (crewsOf(state).length >= MAX_CREWS) return bad('TOO_MANY_CREWS', `最多同时开 ${MAX_CREWS} 个团队。`)
  // Never reuse an id that was already issued (and possibly audited): take the
  // larger of "last issued + 1" and the reserved counter, then persist both.
  const issued = Math.max(0, Math.round(Number(state.seq) || 0))
  const reserved = Math.max(0, Math.round(Number(state.nextSeq) || 0))
  const seq = Math.max(issued + 1, reserved)
  state.seq = seq
  state.nextSeq = seq + 1
  const crew = {
    id: `CR${String(seq).padStart(6, '0')}`,
    pipeline: pipelineId,
    name: safeName(name, `${pipelineId} 团队`),
    token: newToken(),
    roles: [...ROLE_IDS],
    enabled: true,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  }
  state.items.push(crew)
  return { ok: true, crew, created: true, reopened: false, rotated: false }
}

/** The token is the credential, so a caller that already holds it may rotate it. */
export function rotateCrew(state, id, { now = Date.now() } = {}) {
  const crew = crewById(state, id)
  if (!crew) return bad('CREW_UNKNOWN', `没有团队 ${id}。`)
  if (!crew.enabled) return bad('CREW_CLOSED', '这个团队已经关闭；重新开团队只能在面板里由人操作。')
  crew.token = newToken()
  crew.updatedAt = new Date(now).toISOString()
  return { ok: true, crew }
}

export function closeCrew(state, id, { now = Date.now() } = {}) {
  const crew = crewById(state, id)
  if (!crew) return bad('CREW_UNKNOWN', `没有团队 ${id}。`)
  if (!crew.enabled) return { ok: true, crew, changed: false }
  crew.enabled = false
  // Destroy the credential as well: a closed team must not be able to trade even
  // if a stale copy of its token is still floating around.
  crew.token = ''
  crew.updatedAt = new Date(now).toISOString()
  return { ok: true, crew, changed: true }
}

/**
 * Resolve who is calling. The crew wins over the pipeline argument: an agent team
 * cannot name someone else's pipeline, and it cannot smuggle a token across books.
 */
export function crewScope(state, { token, pipeline, crewRequired = false } = {}) {
  const wantedPipeline = String(pipeline || '').trim().toUpperCase()
  const rawToken = String(token || '').trim()
  if (!rawToken) {
    if (crewRequired) {
      return bad('CREW_REQUIRED', `这条管线由它自己的团队操作，请带 crew 凭证（lb_crew action=open pipeline=${wantedPipeline || 'PL...'}）。`)
    }
    return { ok: true, crew: null, pipeline: wantedPipeline || null, human: true }
  }
  const crew = crewByToken(state, rawToken)
  if (!crew) return bad('CREW_UNKNOWN', '团队凭证不认识，可能已经轮换过；请重新 lb_crew action=open 拿新的。')
  if (!crew.enabled) return bad('CREW_DISABLED', `团队 ${crew.id} 已经关闭，不能再下单。`)
  if (wantedPipeline && wantedPipeline !== crew.pipeline) {
    return bad('CREW_SCOPE', `团队 ${crew.id} 只负责 ${crew.pipeline}，不能操作 ${wantedPipeline}。`)
  }
  return { ok: true, crew, pipeline: crew.pipeline, human: false }
}

/**
 * Deleting a team frees its slot (a closed team still occupies one of MAX_CREWS,
 * which is why close is not enough when you are rearranging pipelines).
 * Human-only: the tool and the panel both require confirm="DELETE".
 */
export function deleteCrew(state, id) {
  const crew = crewById(state, id)
  if (!crew) return bad('CREW_UNKNOWN', `没有团队 ${id}。`)
  state.items = crewsOf(state).filter((item) => item.id !== crew.id)
  return { ok: true, crew }
}

export function crewStatusText(crew, { now = Date.now() } = {}) {
  if (!crew) return '未开团队'
  const roleText = (crew.roles || ROLE_IDS)
    .map((id) => CREW_ROLES.find((role) => role.id === id)?.label || id)
    .join(' / ')
  const stamp = crew.updatedAt ? new Date(crew.updatedAt).toISOString().slice(0, 16).replace('T', ' ') : '—'
  return `${crew.id}${crew.enabled ? '' : '（已关闭）'}｜${roleText}｜更新 ${stamp}`
}

function symbolLines(pipeline) {
  const symbols = Array.isArray(pipeline?.symbols) ? pipeline.symbols : []
  if (!symbols.length) return '还没定（研究阶段用 lb_pipeline action=update 写进去）'
  return symbols.slice(0, 40).join('、') + (symbols.length > 40 ? ` 等 ${symbols.length} 个` : '')
}

/**
 * The copy-paste brief for the lead agent. It has to be self-contained: a subagent
 * woken from this text knows the pipeline, the money, the token and the rules.
 */
export function crewBrief(crew, pipeline, { poolLabel = '' } = {}) {
  const direction = describeDirection(pipeline?.direction || {})
  const capital = pipeline?.capital ? capitalText(pipeline.capital) : '未设定'
  const caps = capsText(pipeline?.caps || {})
  const roles = CREW_ROLES.filter((role) => (crew.roles || ROLE_IDS).includes(role.id))
  const lines = [
    `你是交易管线 ${pipeline?.id || '?'}「${pipeline?.name || '?'}」的团队。`,
    `资金：${capital}；所属资金池：${poolLabel || pipeline?.pool || '?'}；方向：${direction}。`,
    `上限：${caps}。`,
    `标的白名单：${symbolLines(pipeline)}。`,
    `团队凭证：crew="${crew.token}"（团队 ${crew.id}）。这张凭证只对这条管线有效，不要外传，也不要拿它去操作别的管线。`,
    '',
    '硬规矩（插件会强制，不是建议）：',
    `1. 本团队只能操作 ${pipeline?.id || '?'}。工具里的 pipeline 与 crew 要一起给；给错管线会被 CREW_SCOPE 拒绝。`,
    '2. 凭证只能交易：白名单、上限、方向、资金都由人设定，带凭证去改这些会被 CREW_SCOPE 拒绝。',
    '3. 白名单外的标的一律会被 DIRECTION_BLOCKED 拒绝；白名单空着等于冻结。',
    '4. 下单必须走 lb_propose（带 confidence 与 evidenceIds）→ lb_review（审过）→ lb_execute_ticket（执行）。',
    `5. 置信度由证据封顶：先 lb_evidence add 登记来源（带 crew="你的凭证" 或 pipeline=${pipeline?.id || 'PL...'}，否则记成全账户级、不算你的功课），再报价；申报低于下限会被拒（实盘模式下转模拟盘影子单）。`,
    '6. 审计是只追加的。不要试图绕过 confirm、不要重复提交同一张票。',
    '7. 实盘模式：管线的持仓类上限（总额/持仓数）读的是模拟账本，实盘下不强制；实盘真正生效的是单笔上限、每日笔数/名义与人工确认短语。',
    '8. 别的线的证据不计入你的置信度上限（口径：你登记的 + 全账户级）；带凭证 list 也只看到这两类，借不来。',
    '',
    '角色分工（每个角色可以是一个 subagent，共享同一张 crew 凭证）：',
  ]
  for (const role of roles) lines.push(`- ${role.label}：${role.brief}`)
  lines.push(
    '',
    '收尾输出（给主 agent）：',
    '- 结论一句话（买/卖/不动，以及为什么）',
    '- 数据三行（报价、证据编号、管线额度还剩多少）',
    '- 下一步动作（谁来做、需要人确认什么）',
  )
  return lines.join('\n')
}

export function loadCrews(file, { now = Date.now() } = {}) {
  const notes = []
  let recovered = false
  if (!file) return { state: defaultCrews(), notes, recovered }
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return { state: defaultCrews(), notes, recovered }
    notes.push(`团队文件读不出来（${error?.message || error}），先当作没有团队。`)
    return { state: defaultCrews(), notes, recovered }
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    recovered = true
    const dest = `${file}.corrupt-${now}`
    try {
      fs.renameSync(file, dest)
      notes.push(`团队文件坏掉了，已改名保留 ${path.basename(dest)}；当前没有团队。`)
    } catch (renameError) {
      notes.push(`团队文件坏掉了，改名也失败了（${renameError?.message || renameError}）。`)
    }
    return { state: defaultCrews(), notes, recovered }
  }
  const state = defaultCrews()
  const storedSeq = Number.isFinite(parsed?.seq) && parsed.seq >= 0 ? Math.round(parsed.seq) : 0
  const storedNext = Number.isFinite(parsed?.nextSeq) && parsed.nextSeq > 0 ? Math.round(parsed.nextSeq) : null
  const items = Array.isArray(parsed?.items) ? parsed.items : []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const pipeline = String(item.pipeline || '').trim().toUpperCase()
    if (!pipeline) continue
    state.items.push({
      // Keep whatever id the record had; a missing or malformed one is replaced
      // below, after the highest real CR number is known.
      id: String(item.id || '').trim().toUpperCase(),
      pipeline,
      name: safeName(item.name, `${pipeline} 团队`),
      token: String(item.token || '').trim().toUpperCase() || newToken(),
      roles: Array.isArray(item.roles) && item.roles.length ? item.roles.filter((id) => ROLE_IDS.includes(id)) : [...ROLE_IDS],
      enabled: item.enabled !== false,
      createdAt: item.createdAt || new Date(now).toISOString(),
      updatedAt: item.updatedAt || new Date(now).toISOString(),
    })
  }
  // `items.length` is not a sequence number: after a delete it reissues an id that
  // was already handed out (and possibly audited). Recover from the stored
  // counters, and never go below the highest CR number actually on disk.
  // Seed with the stored sequence too: an id that is not `CR\d+` used to be
  // renumbered from the on-disk maximum only, which could reissue (and re-audit)
  // a number that had already been handed out before the delete.
  let maxId = Math.max(0, Number(storedSeq) || 0)
  for (const item of state.items) {
    const match = /^CR(\d+)$/.exec(item.id)
    if (match) maxId = Math.max(maxId, Number(match[1]))
  }
  for (const item of state.items) {
    if (/^CR\d+$/.test(item.id)) continue
    maxId += 1
    item.id = `CR${String(maxId).padStart(6, '0')}`
  }
  state.seq = Math.max(storedSeq, maxId)
  state.nextSeq = Math.max(storedNext ?? 0, state.seq + 1)
  return { state, notes, recovered }
}

export function saveCrews(file, state) {
  if (!file) return false
  const dir = path.dirname(file)
  try {
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${file}.tmp-${process.pid}-${++tmpCounter}-${Date.now().toString(36)}`
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
    fs.renameSync(tmp, file)
    return true
  } catch {
    return false
  }
}
