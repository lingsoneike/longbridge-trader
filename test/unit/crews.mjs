// White-box tests for lib/crews.js: the one-team-per-pipeline credential model,
// token rotation/close kill switches, scope rejection and the restart-safe file.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { suite } from './_harness.mjs'
import {
  CREW_ROLES,
  CREW_VERSION,
  MAX_CREW_NAME,
  MAX_CREWS,
  TOKEN_LENGTH,
  closeCrew,
  crewBrief,
  crewById,
  crewByToken,
  crewForPipeline,
  crewScope,
  crewStatusText,
  crewsOf,
  defaultCrews,
  deleteCrew,
  loadCrews,
  newToken,
  openCrew,
  rotateCrew,
  saveCrews,
} from '../../lib/crews.js'

const s = suite('crews')

const NOW = Date.UTC(2026, 0, 5, 4, 5, 6)
const ISO_NOW = new Date(NOW).toISOString()
const TOKEN_SHAPE = /^[0-9A-F]{12}$/

function freshState() {
  return defaultCrews()
}

function pipelineFixture(overrides = {}) {
  return {
    id: 'PL000001',
    name: '半导体',
    pool: 'short',
    capital: { amount: 200000, currency: 'HKD' },
    direction: { theme: '港股半导体', kind: 'equity', riskLevel: 'high' },
    caps: { maxNotional: 200000, maxOrderNotional: 50000, maxDailyOrders: 4, maxDailyNotional: 100000, maxPositions: 5 },
    symbols: ['700.HK', '9988.HK'],
    ...overrides,
  }
}

s.test('crew constants and the four role hats', () => {
  assert.equal(CREW_VERSION, 1)
  assert.equal(MAX_CREWS, 12)
  assert.equal(MAX_CREW_NAME, 40)
  assert.equal(TOKEN_LENGTH, 12)
  assert.deepEqual(CREW_ROLES.map((role) => role.id), ['research', 'trader', 'reviewer', 'runner'])
  assert.deepEqual(CREW_ROLES.map((role) => role.label), ['方向研究员', '交易员', '风控审核', '执行与巡检'])
  for (const role of CREW_ROLES) assert.ok(role.brief.length > 40)
})

s.test('newToken mints 12 uppercase hex characters', () => {
  const token = newToken()
  assert.match(token, TOKEN_SHAPE)
  assert.notEqual(newToken(), newToken())
})

s.test('defaultCrews / crewsOf handle empty and malformed containers', () => {
  assert.deepEqual(freshState(), { version: 1, seq: 0, nextSeq: 1, items: [] })
  assert.deepEqual(crewsOf(null), [])
  assert.deepEqual(crewsOf({}), [])
  assert.deepEqual(crewsOf({ items: 'nope' }), [])
  const items = [{}]
  assert.equal(crewsOf({ items }), items)
})

s.test('crew lookup is trimmed, case-insensitive and null on a blank key', () => {
  const state = freshState()
  const { crew } = openCrew(state, { pipeline: 'pl000001' }, { now: NOW })
  assert.equal(crewById(state, 'cr000001'), crew)
  assert.equal(crewById(state, '  CR000001  '), crew)
  assert.equal(crewById(state, ''), null)
  assert.equal(crewById(state, null), null)
  assert.equal(crewForPipeline(state, 'PL000001'), crew)
  assert.equal(crewForPipeline(state, 'PL9'), null)
  assert.equal(crewByToken(state, crew.token.toLowerCase()), crew)
  assert.equal(crewByToken(state, 'nope'), null)
  assert.equal(crewByToken(state, ''), null)
})

s.test('openCrew creates one CR-numbered team per pipeline', () => {
  const state = freshState()
  const first = openCrew(state, { pipeline: 'pl000001' }, { now: NOW })
  assert.equal(first.ok, true)
  assert.equal(first.created, true)
  assert.equal(first.reopened, false)
  assert.equal(first.rotated, false)
  assert.equal(first.crew.id, 'CR000001')
  assert.equal(first.crew.pipeline, 'PL000001')
  assert.equal(first.crew.name, 'PL000001 团队')
  assert.match(first.crew.token, TOKEN_SHAPE)
  assert.deepEqual(first.crew.roles, ['research', 'trader', 'reviewer', 'runner'])
  assert.equal(first.crew.enabled, true)
  assert.equal(first.crew.createdAt, ISO_NOW)
  assert.equal(first.crew.updatedAt, ISO_NOW)
  assert.equal(state.seq, 1)
  assert.equal(state.nextSeq, 2)
  // a named team keeps its trimmed, capped name
  const second = openCrew(state, { pipeline: 'PL000002', name: `  ${'x'.repeat(60)}  ` }, { now: NOW })
  assert.equal(second.crew.id, 'CR000002')
  assert.equal(second.crew.name.length, MAX_CREW_NAME)
})

s.test('openCrew refuses a blank pipeline', () => {
  assert.deepEqual(openCrew(freshState(), {}, { now: NOW }), {
    ok: false,
    code: 'BAD_PIPELINE',
    message: '要说清是给哪条管线开团队。',
  })
  assert.equal(openCrew(freshState(), { pipeline: '   ' }, { now: NOW }).code, 'BAD_PIPELINE')
})

s.test('openCrew is idempotent while the team is enabled', () => {
  const state = freshState()
  const first = openCrew(state, { pipeline: 'PL1', name: 'one' }, { now: NOW })
  const again = openCrew(state, { pipeline: 'pl1', name: 'two' }, { now: NOW + 1000 })
  assert.equal(again.ok, true)
  assert.equal(again.created, false)
  assert.equal(again.crew, first.crew)
  assert.equal(again.crew.name, 'one')
  assert.equal(state.items.length, 1)
})

s.test('openCrew cannot resurrect a closed team; the panel may rotate it', () => {
  const state = freshState()
  const { crew } = openCrew(state, { pipeline: 'PL1' }, { now: NOW })
  closeCrew(state, crew.id, { now: NOW })
  const oldToken = crew.token
  const refused = openCrew(state, { pipeline: 'PL1' }, { now: NOW })
  assert.deepEqual(refused, {
    ok: false,
    code: 'CREW_CLOSED',
    message: '这个团队已经关闭；重新开团队只能在面板里由人操作。',
  })
  const reopened = openCrew(state, { pipeline: 'PL1' }, { now: NOW + 5000, allowReopen: true })
  assert.equal(reopened.ok, true)
  assert.equal(reopened.created, false)
  assert.equal(reopened.reopened, true)
  assert.equal(reopened.rotated, true)
  assert.equal(reopened.crew.enabled, true)
  assert.notEqual(reopened.crew.token, oldToken)
  assert.equal(reopened.crew.updatedAt, new Date(NOW + 5000).toISOString())
  assert.equal(state.items.length, 1)
})

s.test('openCrew enforces the 12-team ceiling', () => {
  const state = freshState()
  for (let i = 1; i <= MAX_CREWS; i += 1) openCrew(state, { pipeline: `PL${i}` }, { now: NOW })
  assert.deepEqual(openCrew(state, { pipeline: 'PL99' }, { now: NOW }), {
    ok: false,
    code: 'TOO_MANY_CREWS',
    message: `最多同时开 ${MAX_CREWS} 个团队。`,
  })
})

s.test('openCrew allocates ids from seq/nextSeq and never reuses a number', () => {
  const high = freshState()
  high.seq = 7
  high.nextSeq = 3
  assert.equal(openCrew(high, { pipeline: 'PLA' }, { now: NOW }).crew.id, 'CR000008')
  assert.equal(high.seq, 8)
  assert.equal(high.nextSeq, 9)
  // a reserved nextSeq ahead of seq wins
  const reserved = freshState()
  reserved.seq = 1
  reserved.nextSeq = 100
  assert.equal(openCrew(reserved, { pipeline: 'PLB' }, { now: NOW }).crew.id, 'CR000100')
  // garbage counters are normalized to 0
  const garbage = freshState()
  garbage.seq = -5
  garbage.nextSeq = 'x'
  assert.equal(openCrew(garbage, { pipeline: 'PLC' }, { now: NOW }).crew.id, 'CR000001')
})

s.test('rotateCrew rejects unknown/closed teams and rotates a live token', () => {
  const state = freshState()
  assert.deepEqual(rotateCrew(state, 'NOPE', { now: NOW }), {
    ok: false,
    code: 'CREW_UNKNOWN',
    message: '没有团队 NOPE。',
  })
  const { crew } = openCrew(state, { pipeline: 'PL1' }, { now: NOW })
  const oldToken = crew.token
  const rotated = rotateCrew(state, crew.id, { now: NOW + 1000 })
  assert.equal(rotated.ok, true)
  assert.equal(rotated.crew, crew)
  assert.match(crew.token, TOKEN_SHAPE)
  assert.notEqual(crew.token, oldToken)
  assert.equal(crew.updatedAt, new Date(NOW + 1000).toISOString())
  closeCrew(state, crew.id, { now: NOW })
  assert.equal(rotateCrew(state, crew.id, { now: NOW }).code, 'CREW_CLOSED')
})

s.test('closeCrew is idempotent and destroys the credential', () => {
  const state = freshState()
  assert.equal(closeCrew(state, 'NOPE').code, 'CREW_UNKNOWN')
  const { crew } = openCrew(state, { pipeline: 'PL1' }, { now: NOW })
  const closed = closeCrew(state, 'cr000001', { now: NOW + 100 })
  assert.equal(closed.ok, true)
  assert.equal(closed.changed, true)
  assert.equal(crew.enabled, false)
  assert.equal(crew.token, '')
  assert.equal(crew.updatedAt, new Date(NOW + 100).toISOString())
  const again = closeCrew(state, crew.id, { now: NOW + 200 })
  assert.equal(again.ok, true)
  assert.equal(again.changed, false)
  assert.equal(crew.updatedAt, new Date(NOW + 100).toISOString())
})

s.test('crewScope lets a human through and resolves the crew pipeline', () => {
  const state = freshState()
  const { crew } = openCrew(state, { pipeline: 'PL000001' }, { now: NOW })
  assert.deepEqual(crewScope(state, { pipeline: 'pl000001' }), {
    ok: true,
    crew: null,
    pipeline: 'PL000001',
    human: true,
  })
  assert.deepEqual(crewScope(state, {}), { ok: true, crew: null, pipeline: null, human: true })
  const scoped = crewScope(state, { token: crew.token.toLowerCase(), pipeline: 'pl000001' })
  assert.equal(scoped.ok, true)
  assert.equal(scoped.human, false)
  assert.equal(scoped.pipeline, 'PL000001')
  assert.equal(scoped.crew, crew)
  // no pipeline argument: the crew decides
  assert.equal(crewScope(state, { token: crew.token }).pipeline, 'PL000001')
})

s.test('crewScope rejects a missing/unknown token', () => {
  const state = freshState()
  const { crew } = openCrew(state, { pipeline: 'PL1' }, { now: NOW })
  assert.deepEqual(crewScope(state, { crewRequired: true }), {
    ok: false,
    code: 'CREW_REQUIRED',
    message: '这条管线由它自己的团队操作，请带 crew 凭证（lb_crew action=open pipeline=PL...）。',
  })
  assert.match(
    crewScope(state, { crewRequired: true, pipeline: 'pl9' }).message,
    /pipeline=PL9）。$/,
  )
  assert.deepEqual(crewScope(state, { token: 'DEADBEEF0000' }), {
    ok: false,
    code: 'CREW_UNKNOWN',
    message: '团队凭证不认识，可能已经轮换过；请重新 lb_crew action=open 拿新的。',
  })
  closeCrew(state, crew.id, { now: NOW })
  assert.deepEqual(crewScope(state, { token: crew.token || 'DEADBEEF0000' }).code, 'CREW_UNKNOWN')
})

s.test('crewScope refuses a closed team and a cross-pipeline token', () => {
  const state = freshState()
  const { crew } = openCrew(state, { pipeline: 'PL000001' }, { now: NOW })
  assert.deepEqual(crewScope(state, { token: crew.token, pipeline: 'PL000002' }), {
    ok: false,
    code: 'CREW_SCOPE',
    message: '团队 CR000001 只负责 PL000001，不能操作 PL000002。',
  })
  closeCrew(state, crew.id, { now: NOW })
  // closing blanks the token, so a stale token no longer resolves at all
  assert.equal(crewScope(state, { token: crew.token || 'X' }).code, 'CREW_UNKNOWN')
  // a closed record with a token still present is rejected as disabled
  const stale = freshState()
  stale.items.push({ ...crew, token: 'AABBCCDDEEFF', enabled: false })
  assert.deepEqual(crewScope(stale, { token: 'AABBCCDDEEFF' }), {
    ok: false,
    code: 'CREW_DISABLED',
    message: '团队 CR000001 已经关闭，不能再下单。',
  })
})

s.test('deleteCrew frees the slot and keeps the other teams', () => {
  const state = freshState()
  openCrew(state, { pipeline: 'PL1' }, { now: NOW })
  openCrew(state, { pipeline: 'PL2' }, { now: NOW })
  assert.deepEqual(deleteCrew(state, 'missing'), {
    ok: false,
    code: 'CREW_UNKNOWN',
    message: '没有团队 missing。',
  })
  const removed = deleteCrew(state, 'cr000001')
  assert.equal(removed.ok, true)
  assert.equal(removed.crew.id, 'CR000001')
  assert.deepEqual(state.items.map((crew) => crew.id), ['CR000002'])
})

s.test('crewStatusText renders roles, the closed marker and the update stamp', () => {
  assert.equal(crewStatusText(null), '未开团队')
  const state = freshState()
  const { crew } = openCrew(state, { pipeline: 'PL1' }, { now: NOW })
  assert.equal(crewStatusText(crew), 'CR000001｜方向研究员 / 交易员 / 风控审核 / 执行与巡检｜更新 2026-01-05 04:05')
  closeCrew(state, crew.id, { now: NOW })
  assert.equal(crewStatusText(crew), 'CR000001（已关闭）｜方向研究员 / 交易员 / 风控审核 / 执行与巡检｜更新 2026-01-05 04:05')
  // only some roles / unknown role ids degrade to the raw id
  assert.equal(crewStatusText({ id: 'CR9', enabled: true, roles: ['research', 'mystery'] }), 'CR9｜方向研究员 / mystery｜更新 —')
  // missing roles means "all hats"
  assert.equal(crewStatusText({ id: 'CR9', enabled: true }), 'CR9｜方向研究员 / 交易员 / 风控审核 / 执行与巡检｜更新 —')
  // an invalid stamp is a hard error (RangeError), documented here
  assert.throws(() => crewStatusText({ id: 'CR9', enabled: true, updatedAt: 'nope' }), RangeError)
})

s.test('crewBrief is a self-contained brief with capital, caps, token and rules', () => {
  const state = freshState()
  const { crew } = openCrew(state, { pipeline: 'PL000001' }, { now: NOW })
  const lines = crewBrief(crew, pipelineFixture(), { poolLabel: '短线' }).split('\n')
  assert.equal(lines[0], '你是交易管线 PL000001「半导体」的团队。')
  assert.equal(lines[1], '资金：200000.00 HKD；所属资金池：短线；方向：港股半导体 · 股票 · 高风险。')
  assert.equal(lines[2], '上限：总额 200000，单笔 50000，每日 4 笔/100000，持仓 5。')
  assert.equal(lines[3], '标的白名单：700.HK、9988.HK。')
  assert.equal(lines[4], `团队凭证：crew="${crew.token}"（团队 ${crew.id}）。这张凭证只对这条管线有效，不要外传，也不要拿它去操作别的管线。`)
  assert.equal(lines[6], '硬规矩（插件会强制，不是建议）：')
  assert.match(lines[7], /只能操作 PL000001/)
  assert.equal(lines.length, 5 + 1 + 1 + 8 + 1 + 1 + 4 + 1 + 1 + 3)
  assert.ok(lines.includes(`- 方向研究员：${CREW_ROLES[0].brief}`))
  assert.ok(lines.includes(`- 执行与巡检：${CREW_ROLES[3].brief}`))
  assert.equal(lines.at(-4), '收尾输出（给主 agent）：')
  assert.equal(lines.at(-1), '- 下一步动作（谁来做、需要人确认什么）')
})

s.test('crewBrief honours role subsets, pool fallback and long symbol lists', () => {
  const state = freshState()
  const { crew } = openCrew(state, { pipeline: 'PL1' }, { now: NOW })
  crew.roles = ['trader']
  const symbols = Array.from({ length: 45 }, (_, i) => `S${i}.HK`)
  const text = crewBrief(crew, pipelineFixture({ id: 'PL1', name: '半导', pool: 'long', symbols }))
  assert.equal((text.match(/^- (方向研究员|交易员|风控审核|执行与巡检)：/gm) || []).length, 1)
  assert.ok(text.includes('- 交易员：'))
  assert.ok(text.includes('所属资金池：long'))
  assert.ok(text.includes('S39.HK 等 45 个。'))
  // default direction / capital / caps placeholders
  const bare = crewBrief(crew, { id: 'PL2', name: '空' })
  assert.ok(bare.includes('资金：未设定；所属资金池：?；方向：未设置方向。'))
  assert.ok(bare.includes('标的白名单：还没定（研究阶段用 lb_pipeline action=update 写进去）。'))
})

s.test('loadCrews without a file (or a missing file) returns defaults', () => {
  assert.deepEqual(loadCrews(''), { state: defaultCrews(), notes: [], recovered: false })
  const dir = s.dir()
  assert.deepEqual(loadCrews(path.join(dir, 'crews.json')), { state: defaultCrews(), notes: [], recovered: false })
})

s.test('loadCrews notes an unreadable file and starts empty', () => {
  const dir = s.dir()
  const target = path.join(dir, 'as-directory')
  mkdirSync(target)
  const { state, notes, recovered } = loadCrews(target)
  assert.deepEqual(state, defaultCrews())
  assert.equal(recovered, false)
  assert.equal(notes.length, 1)
  assert.match(notes[0], /^团队文件读不出来（/)
  assert.match(notes[0], /），先当作没有团队。$/)
})

s.test('loadCrews backs up a corrupt JSON file and explains it', () => {
  const dir = s.dir()
  const file = path.join(dir, 'crews.json')
  writeFileSync(file, '{ broken', 'utf8')
  const now = 1234567890
  const { state, notes, recovered } = loadCrews(file, { now })
  assert.deepEqual(state, defaultCrews())
  assert.equal(recovered, true)
  assert.equal(notes[0], `团队文件坏掉了，已改名保留 ${path.basename(`${file}.corrupt-${now}`)}；当前没有团队。`)
  assert.ok(existsSync(`${file}.corrupt-${now}`))
  assert.equal(existsSync(file), false)
})

s.test('loadCrews explains a corrupt file it could not rename', () => {
  const dir = s.dir()
  const file = path.join(dir, 'crews.json')
  writeFileSync(file, '{ broken', 'utf8')
  const now = 1234567890
  mkdirSync(`${file}.corrupt-${now}`, { recursive: true })
  const { state, notes, recovered } = loadCrews(file, { now })
  assert.equal(recovered, true)
  assert.deepEqual(state, defaultCrews())
  assert.match(notes[0], /^团队文件坏掉了，改名也失败了（/)
  assert.equal(existsSync(file), true)
})

s.test('loadCrews normalizes items, roles, tokens and sequence numbers', () => {
  const file = s.json('crews.json', {
    version: 1,
    seq: 4,
    nextSeq: 9,
    items: [
      {
        id: 'cr000002',
        pipeline: 'pl000001',
        name: '  研究队  ',
        token: 'aabbccddeeff',
        roles: ['research', 'bogus'],
        enabled: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
      { id: 'CR000005', pipeline: 'PL000002', roles: [] },
      { id: 'not-a-number', pipeline: 'PL000003' },
      { pipeline: '' },
      null,
      'string',
    ],
  })
  const { state, notes, recovered } = loadCrews(file, { now: NOW })
  assert.deepEqual(notes, [])
  assert.equal(recovered, false)
  assert.equal(state.items.length, 3)
  assert.deepEqual(state.items.map((crew) => crew.id), ['CR000002', 'CR000005', 'CR000006'])
  const first = state.items[0]
  assert.equal(first.pipeline, 'PL000001')
  assert.equal(first.name, '研究队')
  assert.equal(first.token, 'AABBCCDDEEFF')
  assert.deepEqual(first.roles, ['research'])
  assert.equal(first.enabled, false)
  assert.equal(first.createdAt, '2026-01-01T00:00:00.000Z')
  // empty roles mean all four hats; a missing token is minted
  assert.deepEqual(state.items[1].roles, ['research', 'trader', 'reviewer', 'runner'])
  assert.match(state.items[1].token, TOKEN_SHAPE)
  assert.equal(state.items[1].name, 'PL000002 团队')
  assert.equal(state.items[1].createdAt, ISO_NOW)
  // seq = max(storedSeq, highest CR id); nextSeq = max(storedNext, seq + 1)
  assert.equal(state.seq, 6)
  assert.equal(state.nextSeq, 9)
})

s.test('loadCrews renumbers malformed ids above both the disk floor and the stored seq', () => {
  const file = s.json('crews.json', {
    seq: 40,
    nextSeq: 50,
    items: [{ id: 'BAD', pipeline: 'PL1' }],
  })
  const { state } = loadCrews(file, { now: NOW })
  // A malformed id is renumbered above the highest of (real CR ids on disk,
  // stored seq): seeding from the disk floor alone reused CR000001, an id that
  // may already have been issued and audited before the delete.
  assert.equal(state.items[0].id, 'CR000041')
  // The counter advances with the id it just issued, so a later create() cannot
  // hand out CR000041 a second time.
  assert.equal(state.seq, 41)
  assert.equal(state.nextSeq, 50)
  // garbage counters fall back to sane values
  const garbage = s.json('g.json', { seq: -2, nextSeq: 0, items: 'nope' })
  const loaded = loadCrews(garbage, { now: NOW }).state
  assert.deepEqual(loaded, defaultCrews())
})

s.test('saveCrews writes pretty JSON atomically and reports failures', () => {
  const dir = s.dir()
  const file = path.join(dir, 'crews.json')
  const state = freshState()
  openCrew(state, { pipeline: 'PL1' }, { now: NOW })
  assert.equal(saveCrews(file, state), true)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), state)
  assert.deepEqual(readdirSync(dir), ['crews.json'])
  // blank path is a silent no-op
  assert.equal(saveCrews('', state), false)
  // unwritable parent: a file where a directory is needed
  const blocker = path.join(dir, 'blocked')
  writeFileSync(blocker, 'x')
  assert.equal(saveCrews(path.join(blocker, 'crews.json'), state), false)
})

await s.run()
