// White-box unit tests for lib/pipelines.js — capital pipelines: one pot of money
// plus one direction (theme / asset class / risk level / explicit whitelist), with
// hard caps derived from the money.
//
// Runnable on its own:  node test/unit/pipelines.mjs
// The module is imported, never copied; the tests only read exported behaviour.
import assert from 'node:assert/strict'
import path from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { suite } from './_harness.mjs'
import * as P from '../../lib/pipelines.js'

const s = suite('pipelines')

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5)
const NOW_ISO = '2026-01-02T03:04:05.000Z'

// Caps for a 100k HKD pipeline, matching what deriveCaps() produces.
const CAPS = {
  maxNotional: 100000,
  maxOrderNotional: 25000,
  maxDailyOrders: 4,
  maxDailyNotional: 50000,
  maxPositions: 2,
}

function basePipe(extra = {}) {
  return {
    id: 'PL000001',
    name: '港股半导体',
    pool: 'short',
    direction: { theme: '港股半导体', kind: 'equity', riskLevel: 'medium' },
    currency: 'HKD',
    markets: ['HK'],
    symbols: ['700.HK', '9988.HK'],
    capital: { amount: 100000, currency: 'HKD' },
    caps: { ...CAPS },
    enabled: true,
    note: '',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...extra,
  }
}

function freshState() {
  return P.defaultPipelines()
}

function ok(result) {
  assert.equal(result.ok, true, `expected ok, got ${JSON.stringify(result)}`)
  return result
}

function fails(result, code, contains) {
  assert.equal(result.ok, false, `expected failure ${code}, got ${JSON.stringify(result)}`)
  assert.equal(result.code, code, `expected code ${code}, got ${result.code}: ${result.message}`)
  if (contains) {
    assert.ok(
      String(result.message).includes(contains),
      `message ${JSON.stringify(result.message)} should include ${JSON.stringify(contains)}`,
    )
  }
  return result
}

function createOk(state, input = {}) {
  return ok(P.createPipeline(state, { name: '港股半导体', pool: 'short', capital: 100000, theme: '港股半导体', ...input }, { now: NOW })).pipeline
}

// Structured path: no capital, caps spelled out. Used for update/shape tests.
function structuredOk(state, input = {}) {
  return ok(
    P.createPipeline(
      state,
      { name: '结构化管线', pool: 'short', markets: ['HK'], caps: { ...P.DEFAULT_CAPS }, ...input },
      { now: NOW },
    ),
  ).pipeline
}

// ---------------------------------------------------------------------------
// constants & tiny helpers
// ---------------------------------------------------------------------------

s.test('constants are the external contract', () => {
  assert.equal(P.PIPELINE_VERSION, 1)
  assert.equal(P.MAX_PIPELINES, 12)
  assert.equal(P.MAX_SYMBOLS, 200)
  assert.equal(P.MAX_NAME, 40)
  assert.equal(P.MAX_THEME, 40)
  assert.equal(P.MAX_NOTE, 200)
  assert.equal(P.MAX_PIPELINE_DECISIONS, 50)
  assert.equal(P.MIN_CAPITAL, 100)
  assert.equal(P.MAX_CAPITAL, 100000000)
  assert.deepEqual(P.POOL_IDS, ['short', 'long'])
  assert.deepEqual(P.KINDS, ['equity', 'bond', 'etf', 'index', 'crypto', 'fund', 'mixed'])
  assert.deepEqual(P.RISK_LEVELS, ['low', 'medium', 'high'])
  assert.deepEqual(P.MARKETS, ['HK', 'US', 'SH', 'SZ'])
  assert.deepEqual(P.CURRENCIES, ['HKD', 'USD', 'CNH'])
  assert.deepEqual(P.DEFAULT_CAPS, {
    maxNotional: 60000,
    maxOrderNotional: 20000,
    maxDailyOrders: 3,
    maxDailyNotional: 40000,
    maxPositions: 5,
  })
  assert.equal(P.KIND_LABEL.equity, '股票')
  assert.equal(P.KIND_LABEL.crypto, '加密')
  assert.equal(P.RISK_LABEL.medium, '中风险')
})

s.test('normalizeCurrency: defaults to HKD, trims, uppercases, CNY→CNH', () => {
  assert.equal(P.normalizeCurrency(), 'HKD')
  assert.equal(P.normalizeCurrency(null), 'HKD')
  assert.equal(P.normalizeCurrency(''), 'HKD')
  assert.equal(P.normalizeCurrency(' usd '), 'USD')
  assert.equal(P.normalizeCurrency('cny'), 'CNH')
  assert.equal(P.normalizeCurrency('eur'), 'EUR')
})

s.test('marketsForCurrency derives markets; unknown currency has none', () => {
  assert.deepEqual(P.marketsForCurrency('HKD'), ['HK'])
  assert.deepEqual(P.marketsForCurrency('usd'), ['US'])
  assert.deepEqual(P.marketsForCurrency('CNH'), ['SH', 'SZ'])
  assert.deepEqual(P.marketsForCurrency('CNY'), ['SH', 'SZ'])
  assert.deepEqual(P.marketsForCurrency('EUR'), [])
  assert.deepEqual(P.marketsForCurrency(), ['HK'])
})

s.test('capitalText formats money or says 未设定', () => {
  assert.equal(P.capitalText(null), '未设定')
  assert.equal(P.capitalText({}), '未设定')
  assert.equal(P.capitalText({ amount: 0, currency: 'HKD' }), '未设定')
  assert.equal(P.capitalText({ amount: 'nope', currency: 'HKD' }), '未设定')
  assert.equal(P.capitalText({ amount: 100000, currency: 'usd' }), '100000.00 USD')
  assert.equal(P.capitalText({ amount: '123.456', currency: 'CNY' }), '123.46 CNH')
})

s.test('deriveCaps derives caps from capital and applies overrides', () => {
  assert.deepEqual(P.deriveCaps(100000), {
    ok: true,
    caps: { maxNotional: 100000, maxOrderNotional: 25000, maxDailyOrders: 4, maxDailyNotional: 50000, maxPositions: 5 },
  })
  // .5 rounds up, so 100001 → maxDailyNotional 50001
  assert.deepEqual(P.deriveCaps(100001).caps, {
    maxNotional: 100001,
    maxOrderNotional: 25000,
    maxDailyOrders: 4,
    maxDailyNotional: 50001,
    maxPositions: 5,
  })
  assert.deepEqual(P.deriveCaps(100000, { maxPositions: 3 }).caps.maxPositions, 3)
  fails(P.deriveCaps(100000, { maxPositions: 0 }), 'BAD_CAP', 'maxPositions')
  fails(P.deriveCaps(100000, { maxDailyOrders: 101 }), 'BAD_CAP', '最多 100 笔/天')
  fails(P.deriveCaps(100000, { maxPositions: 101 }), 'BAD_CAP', '最多 100 个')
})

s.test('defaultPipelines / localDay', () => {
  assert.deepEqual(P.defaultPipelines(), { version: 1, seq: 0, items: [], decisions: [] })
  const at = new Date(2026, 0, 2, 3, 4, 5).getTime()
  const d = new Date(at)
  const expected = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  assert.equal(P.localDay(at), expected)
  assert.match(P.localDay(NOW), /^\d{4}-\d{2}-\d{2}$/)
})

s.test('currencyOfSymbol / marketOfSymbol map the suffix', () => {
  assert.equal(P.currencyOfSymbol('700.HK'), 'HKD')
  assert.equal(P.currencyOfSymbol('aapl.us'), 'USD')
  assert.equal(P.currencyOfSymbol('600519.SH'), 'CNH')
  assert.equal(P.currencyOfSymbol('000001.SZ'), 'CNH')
  assert.equal(P.currencyOfSymbol('BTC'), null)
  assert.equal(P.currencyOfSymbol(undefined), null)
  assert.equal(P.marketOfSymbol('700.hk'), 'HK')
  assert.equal(P.marketOfSymbol('BTC'), 'BTC')
  assert.equal(P.marketOfSymbol(''), '')
})

s.test('validateShape: the one invariant currency ↔ markets ↔ symbols', () => {
  assert.deepEqual(P.validateShape({ currency: 'HKD', markets: ['HK'], symbols: ['700.HK'] }), { ok: true })
  fails(P.validateShape({ currency: 'EUR', markets: ['HK'], symbols: [] }), 'BAD_CURRENCY', 'currency 只能是')
  fails(P.validateShape({ currency: 'HKD', markets: [], symbols: [] }), 'BAD_MARKETS', '至少要有一个市场')
  fails(P.validateShape({ currency: 'HKD', markets: ['HK', 'JP'], symbols: [] }), 'BAD_MARKET', 'market 只能是')
  fails(
    P.validateShape({ currency: 'USD', markets: ['HK'], symbols: [] }),
    'CURRENCY_MISMATCH',
    '结算币种是 HKD',
  )
  fails(P.validateShape({ currency: 'HKD', markets: ['HK'], symbols: ['700.XX'] }), 'BAD_SYMBOL', '市场后缀不认识')
  fails(
    P.validateShape({ currency: 'HKD', markets: ['HK'], symbols: ['AAPL.US'] }),
    'SYMBOL_OUTSIDE_MARKETS',
    '但管线只开了 HK',
  )
})

s.test('describeDirection / capsText', () => {
  assert.equal(
    P.describeDirection({ theme: '港股半导体', kind: 'equity', riskLevel: 'medium' }),
    '港股半导体 · 股票 · 中风险',
  )
  assert.equal(P.describeDirection({ theme: '只写方向' }), '只写方向')
  assert.equal(P.describeDirection({ kind: 'unknown-kind' }), 'unknown-kind')
  assert.equal(P.describeDirection({}), '未设置方向')
  assert.equal(P.describeDirection(), '未设置方向')
  assert.equal(P.capsText(CAPS), '总额 100000，单笔 25000，每日 4 笔/50000，持仓 2')
  assert.equal(P.capsText({}), '总额 undefined，单笔 undefined，每日 undefined 笔/undefined，持仓 undefined')
})

// ---------------------------------------------------------------------------
// persistence
// ---------------------------------------------------------------------------

s.test('loadPipelines: missing file returns an empty state', () => {
  const file = path.join(s.dir(), 'nope.json')
  const result = P.loadPipelines(file)
  assert.equal(result.recovered, null)
  assert.deepEqual(result.notes, [])
  assert.deepEqual(result.state, P.defaultPipelines())
})

s.test('loadPipelines: corrupt JSON is renamed aside and yields defaults', () => {
  const file = path.join(s.dir(), 'pipelines.json')
  writeFileSync(file, '{ this is not json')
  const result = P.loadPipelines(file)
  assert.equal(result.state.items.length, 0)
  assert.equal(result.notes.length, 1)
  assert.ok(result.notes[0].includes('已改名备份'))
  assert.ok(result.recovered && existsSync(result.recovered))
  assert.equal(existsSync(file), false)
})

s.test('loadPipelines: non-object / items-not-array falls back to defaults', () => {
  const dir = s.dir()
  const nullFile = s.json('null.json', null, dir)
  assert.deepEqual(P.loadPipelines(nullFile).state, P.defaultPipelines())
  const objFile = s.json('obj.json', { version: 1, items: { nope: true } }, dir)
  assert.deepEqual(P.loadPipelines(objFile).state, P.defaultPipelines())
})

s.test('loadPipelines: merges caps, disables broken records, recomputes seq, caps decisions', () => {
  const item = (id, extra = {}) => ({
    id,
    name: `管线${id}`,
    pool: 'short',
    direction: { theme: 't', kind: 'equity', riskLevel: 'low' },
    currency: 'HKD',
    markets: ['HK'],
    symbols: [],
    capital: { amount: 100000, currency: 'HKD' },
    caps: { ...CAPS },
    enabled: true,
    note: '',
    ...extra,
  })
  const file = s.json('pipelines.json', {
    version: 1,
    seq: 2,
    items: [
      item('PL000002'),
      item('PL000007', { caps: { maxPositions: 3 } }),
      item('PL000003', { currency: 'USD' }),
      item('PL000004', { caps: { maxPositions: 0 } }),
      { name: 'no-id' },
      null,
    ],
    decisions: Array.from({ length: 60 }, (_, i) => ({ action: 'update', pipelineId: 'PL000002', at: `t${i}` })),
  })
  const { state, notes, recovered } = P.loadPipelines(file)
  assert.equal(recovered, null)
  assert.equal(state.items.length, 4)
  assert.equal(state.seq, 7)
  assert.equal(state.decisions.length, P.MAX_PIPELINE_DECISIONS)
  assert.equal(state.decisions[0].at, 't10')
  assert.equal(state.decisions.at(-1).at, 't59')
  assert.equal(notes.length, 2)
  const byId = (id) => state.items.find((row) => row.id === id)
  assert.equal(byId('PL000002').enabled, true)
  assert.equal(byId('PL000007').caps.maxNotional, P.DEFAULT_CAPS.maxNotional)
  assert.equal(byId('PL000007').caps.maxPositions, 3)
  assert.equal(byId('PL000003').enabled, false)
  assert.ok(byId('PL000003').disabledReason.includes('结算币种'))
  assert.equal(byId('PL000004').enabled, false)
  assert.ok(byId('PL000004').disabledReason.includes('maxPositions'))
  assert.deepEqual(byId('PL000004').caps, P.DEFAULT_CAPS)
})

s.test('savePipelines round-trips through disk with a trailing newline', () => {
  const state = freshState()
  createOk(state)
  const file = path.join(s.dir(), 'nested', 'pipelines.json')
  assert.equal(P.savePipelines(file, state), true)
  assert.ok(existsSync(file))
  const text = readFileSync(file, 'utf8')
  assert.ok(text.endsWith('\n'))
  assert.deepEqual(JSON.parse(text), state)
  const reloaded = P.loadPipelines(file)
  assert.equal(reloaded.state.items.length, 1)
  assert.equal(reloaded.state.items[0].id, 'PL000001')
  assert.equal(reloaded.state.items[0].caps.maxNotional, 100000)
})

s.test('savePipelines returns false when the path cannot be written', () => {
  const dir = s.dir()
  const blocker = path.join(dir, 'blocker')
  writeFileSync(blocker, 'x')
  assert.equal(P.savePipelines(path.join(blocker, 'pipelines.json'), freshState()), false)
  assert.equal(P.savePipelines('', freshState()), false)
})

// ---------------------------------------------------------------------------
// lookups
// ---------------------------------------------------------------------------

s.test('pipelinesOf filters by pool and by enabled state', () => {
  const state = freshState()
  createOk(state, { name: '短的', pool: 'short' })
  createOk(state, { name: '长的', pool: 'long' })
  createOk(state, { name: '停用的', pool: 'short' })
  P.setPipelineEnabled(state, 'PL000003', false)
  assert.equal(P.pipelinesOf(state).length, 3)
  assert.equal(P.pipelinesOf(state, 'short').length, 2)
  assert.equal(P.pipelinesOf(state, 'long').length, 1)
  assert.equal(P.pipelinesOf(state, 'short', { enabledOnly: true }).length, 1)
  assert.equal(P.pipelinesOf(state, null, { enabledOnly: true }).length, 2)
  assert.deepEqual(P.pipelinesOf(null), [])
})

s.test('pipelineById trims and uppercases the lookup', () => {
  const state = freshState()
  const pipe = createOk(state)
  assert.equal(P.pipelineById(state, ' PL000001 '), pipe)
  assert.equal(P.pipelineById(state, 'pl000001'), pipe)
  assert.equal(P.pipelineById(state, 'PL999999'), null)
  assert.equal(P.pipelineById(state, ''), null)
  assert.equal(P.pipelineById(null, 'PL000001'), null)
})

// Note (known defect, see final report): loadPipelines keeps a hand-edited id's
// casing verbatim while pipelineById uppercases the query, so a lower-case id can
// never be found. The current behaviour is pinned here only to document it.
s.test('loadPipelines normalizes id casing so pipelineById can find the record', () => {
  const dir = s.dir()
  const file = s.json('pipelines.json', {
    version: 1,
    seq: 1,
    items: [
      {
        id: 'pl000001',
        name: '小写 id',
        pool: 'short',
        direction: { theme: '', kind: 'equity', riskLevel: 'medium' },
        currency: 'HKD',
        markets: ['HK'],
        symbols: [],
        caps: { ...P.DEFAULT_CAPS },
        enabled: true,
        note: '',
      },
    ],
    decisions: [],
  }, dir)
  const { state } = P.loadPipelines(file)
  assert.equal(state.items[0].id, 'PL000001')
  assert.equal(P.pipelineById(state, 'PL000001')?.id, 'PL000001')
  assert.equal(P.pipelineById(state, 'pl000001')?.id, 'PL000001')
})

// ---------------------------------------------------------------------------
// createPipeline
// ---------------------------------------------------------------------------

s.test('createPipeline: human path (capital) derives caps and records the creation', () => {
  const state = freshState()
  const pipe = createOk(state)
  assert.equal(pipe.id, 'PL000001')
  assert.equal(pipe.name, '港股半导体')
  assert.equal(pipe.pool, 'short')
  assert.deepEqual(pipe.direction, { theme: '港股半导体', kind: 'mixed', riskLevel: 'medium' })
  assert.equal(pipe.currency, 'HKD')
  assert.deepEqual(pipe.markets, ['HK'])
  assert.deepEqual(pipe.symbols, [])
  assert.deepEqual(pipe.capital, { amount: 100000, currency: 'HKD' })
  assert.deepEqual(pipe.caps, {
    maxNotional: 100000,
    maxOrderNotional: 25000,
    maxDailyOrders: 4,
    maxDailyNotional: 50000,
    maxPositions: 5,
  })
  assert.equal(pipe.enabled, true)
  assert.equal(pipe.note, '')
  assert.equal(pipe.createdAt, NOW_ISO)
  assert.equal(pipe.updatedAt, NOW_ISO)
  assert.equal(state.seq, 1)
  assert.deepEqual(state.items, [pipe])
  assert.equal(state.decisions.length, 1)
  assert.equal(state.decisions[0].action, 'create')
  assert.equal(state.decisions[0].pipelineId, 'PL000001')
  assert.equal(state.decisions[0].at, NOW_ISO)
  assert.deepEqual(state.decisions[0].after, pipe)
})

s.test('createPipeline: name falls back to theme; explicit fields win', () => {
  const state = freshState()
  const thematic = ok(P.createPipeline(state, { pool: 'short', capital: 100000, theme: 'AI 算力' }, { now: NOW })).pipeline
  assert.equal(thematic.name, 'AI 算力')
  const explicit = ok(
    P.createPipeline(
      state,
      { name: '自定义名字', pool: 'long', capital: 100000, theme: '方向说明', kind: 'etf', riskLevel: 'high', note: '  备注  ' },
      { now: NOW },
    ),
  ).pipeline
  assert.equal(explicit.name, '自定义名字')
  assert.deepEqual(explicit.direction, { theme: '方向说明', kind: 'etf', riskLevel: 'high' })
  assert.equal(explicit.note, '备注')
  assert.equal(explicit.id, 'PL000002')
})

s.test('createPipeline: sequence increments and ids are zero padded', () => {
  const state = freshState()
  assert.equal(createOk(state, { name: '一' }).id, 'PL000001')
  assert.equal(createOk(state, { name: '二' }).id, 'PL000002')
  assert.equal(state.seq, 2)
})

s.test('createPipeline: CNY is stored as CNH and derives the A-share markets', () => {
  const state = freshState()
  const pipe = ok(
    P.createPipeline(
      state,
      { name: 'A股管线', pool: 'long', theme: 'A股', capital: { amount: 100000, currency: 'CNY' } },
      { now: NOW },
    ),
  ).pipeline
  assert.equal(pipe.currency, 'CNH')
  assert.deepEqual(pipe.markets, ['SH', 'SZ'])
  assert.deepEqual(pipe.capital, { amount: 100000, currency: 'CNH' })

  const onlySz = ok(
    P.createPipeline(
      state,
      { name: '深市', pool: 'long', capital: { amount: 100000, currency: 'CNY' }, markets: ['SZ'] },
      { now: NOW },
    ),
  ).pipeline
  assert.deepEqual(onlySz.markets, ['SZ'])
})

s.test('createPipeline: string capital and deduplicated upper-case symbols', () => {
  const state = freshState()
  const pipe = ok(
    P.createPipeline(
      state,
      {
        name: '符号',
        pool: 'short',
        capital: '50000',
        symbols: ['700.hk', ' 700.HK ', '', '9988.hk', null],
      },
      { now: NOW },
    ),
  ).pipeline
  assert.deepEqual(pipe.capital, { amount: 50000, currency: 'HKD' })
  assert.deepEqual(pipe.symbols, ['700.HK', '9988.HK'])
  assert.equal(pipe.caps.maxNotional, 50000)
})

s.test('createPipeline: structured path (no capital, explicit caps)', () => {
  const state = freshState()
  const pipe = ok(
    P.createPipeline(
      state,
      {
        name: '美股科技',
        pool: 'long',
        markets: ['US'],
        currency: 'USD',
        symbols: ['AAPL.US'],
        caps: { ...P.DEFAULT_CAPS },
      },
      { now: NOW },
    ),
  ).pipeline
  assert.equal(pipe.capital, null)
  assert.equal(pipe.currency, 'USD')
  assert.deepEqual(pipe.markets, ['US'])
  assert.deepEqual(pipe.symbols, ['AAPL.US'])
  assert.deepEqual(pipe.caps, P.DEFAULT_CAPS)
  assert.deepEqual(pipe.direction, { theme: '', kind: 'equity', riskLevel: 'medium' })
  // Markets can also derive the currency when it is omitted.
  const derived = structuredOk(freshState(), { name: '派生币种', markets: ['US'], symbols: ['AAPL.US'] })
  assert.equal(derived.currency, 'USD')
})

s.test('createPipeline: too many pipelines / bad pool / missing money', () => {
  const full = { ...P.defaultPipelines(), items: Array.from({ length: P.MAX_PIPELINES }, () => ({})) }
  fails(P.createPipeline(full, { name: 'x', pool: 'short', capital: 100000 }), 'TOO_MANY_PIPELINES', '最多 12 条管线')
  fails(P.createPipeline(freshState(), { name: 'x', pool: 'mid', capital: 100000 }), 'BAD_POOL', 'short 或 long')
  fails(P.createPipeline(freshState(), { name: 'x', pool: 'short' }), 'CAPITAL_REQUIRED', '资金')
})

s.test('createPipeline: bad capital, currency and market pairing', () => {
  fails(P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 50 }), 'BAD_CAPITAL', '资金至少 100')
  fails(P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 'abc' }), 'BAD_CAPITAL', '大于 0')
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: { amount: 100000, currency: 'EUR' } }),
    'BAD_CURRENCY',
    '币种只能是',
  )
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 100000, markets: ['US'] }),
    'CURRENCY_MISMATCH',
    'HKD 资金只能做 HK',
  )
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', markets: ['JP'], caps: { ...P.DEFAULT_CAPS } }),
    'BAD_MARKET',
    'market 只能是',
  )
})

s.test('createPipeline: name / kind / risk / theme / note validation', () => {
  fails(P.createPipeline(freshState(), { name: 'x'.repeat(41), pool: 'short', capital: 100000 }), 'NAME_TOO_LONG', '名字最多 40 字')
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 100000, kind: 'stock' }),
    'BAD_KIND',
    'kind 只能是',
  )
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 100000, riskLevel: 'lowish' }),
    'BAD_RISK',
    'riskLevel 只能是',
  )
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 100000, theme: 'x'.repeat(41) }),
    'THEME_TOO_LONG',
    '方向说明最多 40 字',
  )
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 100000, note: 'x'.repeat(201) }),
    'NOTE_TOO_LONG',
    '备注最多 200 字',
  )
  fails(P.createPipeline(freshState(), { name: '', pool: 'short', caps: { ...P.DEFAULT_CAPS } }), 'NAME_REQUIRED', '名字')
})

s.test('createPipeline: duplicate name is rejected', () => {
  const state = freshState()
  createOk(state, { name: '唯一' })
  fails(P.createPipeline(state, { name: '唯一', pool: 'long', capital: 100000 }), 'NAME_TAKEN', '已经有叫「唯一」')
})

s.test('createPipeline: whitelist symbol shape is enforced', () => {
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 100000, symbols: ['700.XX'] }),
    'BAD_SYMBOL',
    '市场后缀不认识',
  )
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 100000, symbols: ['AAPL.US'] }),
    'SYMBOL_OUTSIDE_MARKETS',
    '只开了 HK',
  )
  fails(
    P.createPipeline(
      freshState(),
      { name: 'x', pool: 'short', capital: 100000, symbols: Array.from({ length: 201 }, (_, i) => `${1000 + i}.HK`) },
    ),
    'TOO_MANY_SYMBOLS',
    '最多 200 个',
  )
})

s.test('createPipeline: caps overrides must stay consistent with the money', () => {
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 100000, caps: { maxNotional: 200000 } }),
    'BAD_CAP',
    '不能超过管线资金',
  )
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 100000, caps: { maxPositions: 0 } }),
    'BAD_CAP',
    'maxPositions 必须是正数',
  )
  fails(
    P.createPipeline(freshState(), { name: 'x', pool: 'short', capital: 100000, caps: { maxDailyOrders: 101 } }),
    'BAD_CAP',
    '最多 100 笔/天',
  )
  // A tightening override is fine.
  const tightened = ok(
    P.createPipeline(
      freshState(),
      { name: 'x', pool: 'short', capital: 100000, caps: { maxPositions: 2, maxOrderNotional: 5000 } },
      { now: NOW },
    ),
  ).pipeline
  assert.equal(tightened.caps.maxPositions, 2)
  assert.equal(tightened.caps.maxOrderNotional, 5000)
  assert.equal(tightened.caps.maxNotional, 100000)
})

// ---------------------------------------------------------------------------
// updatePipeline
// ---------------------------------------------------------------------------

s.test('updatePipeline: patches identity, direction, whitelist and caps; records before/after', () => {
  const state = freshState()
  const pipe = createOk(state)
  const later = NOW + 1000
  const result = ok(
    P.updatePipeline(
      state,
      'pl000001',
      {
        name: '改名',
        theme: '新方向',
        kind: 'etf',
        riskLevel: 'high',
        note: '备注',
        symbols: ['0005.HK'],
        caps: { maxPositions: 3 },
      },
      { now: later },
    ),
  )
  const updated = result.pipeline
  assert.equal(updated.id, 'PL000001')
  assert.equal(updated.name, '改名')
  assert.deepEqual(updated.direction, { theme: '新方向', kind: 'etf', riskLevel: 'high' })
  assert.deepEqual(updated.symbols, ['0005.HK'])
  assert.equal(updated.note, '备注')
  assert.equal(updated.caps.maxPositions, 3)
  assert.equal(updated.caps.maxNotional, 100000)
  assert.equal(updated.updatedAt, new Date(later).toISOString())
  assert.equal(updated.createdAt, NOW_ISO)
  assert.equal(state.items[0], updated)
  assert.equal(state.decisions.length, 2)
  const decision = state.decisions.at(-1)
  assert.equal(decision.action, 'update')
  assert.equal(decision.pipelineId, 'PL000001')
  assert.equal(decision.before.name, '港股半导体')
  assert.equal(decision.after.name, '改名')
  assert.deepEqual(decision.before.direction, { theme: '港股半导体', kind: 'mixed', riskLevel: 'medium' })
  assert.equal(decision.at, new Date(later).toISOString())
  assert.equal(result.clampedCaps, undefined)
})

s.test('updatePipeline: unknown pipeline', () => {
  fails(P.updatePipeline(freshState(), 'PL999999', { note: 'x' }), 'PIPELINE_UNKNOWN', '没有管线')
})

s.test('updatePipeline: capital needs confirmation and keeps the currency', () => {
  const state = freshState()
  const pipe = createOk(state)
  fails(P.updatePipeline(state, pipe.id, { capital: 50000 }), 'CONFIRM_REQUIRED', 'confirm="CAPITAL"')
  fails(
    P.updatePipeline(state, pipe.id, { capital: 50 }, { allowCapital: true }),
    'BAD_CAPITAL',
    '资金至少 100',
  )
  fails(
    P.updatePipeline(state, pipe.id, { capital: { amount: 60000, currency: 'USD' } }, { allowCapital: true }),
    'BAD_CURRENCY',
    '不能换成 USD',
  )
})

s.test('updatePipeline: shrinking capital clamps the caps it can no longer cover', () => {
  const state = freshState()
  const pipe = createOk(state)
  const result = ok(P.updatePipeline(state, pipe.id, { capital: 60000 }, { now: NOW + 5, allowCapital: true }))
  assert.deepEqual(result.pipeline.capital, { amount: 60000, currency: 'HKD' })
  assert.deepEqual(result.clampedCaps, ['maxNotional'])
  assert.deepEqual(result.pipeline.caps, {
    maxNotional: 60000,
    maxOrderNotional: 25000,
    maxDailyOrders: 4,
    maxDailyNotional: 50000,
    maxPositions: 5,
  })
})

s.test('updatePipeline: growing capital does not silently grow the caps', () => {
  const state = freshState()
  const pipe = createOk(state)
  const result = ok(P.updatePipeline(state, pipe.id, { capital: 200000 }, { allowCapital: true }))
  assert.equal('clampedCaps' in result, false)
  assert.equal(result.pipeline.capital.amount, 200000)
  assert.equal(result.pipeline.caps.maxNotional, 100000)
})

s.test('updatePipeline: a capital pipeline cannot switch currency or markets', () => {
  const state = freshState()
  const pipe = createOk(state)
  fails(P.updatePipeline(state, pipe.id, { currency: 'USD' }), 'CURRENCY_LOCKED', '新建管线')
  fails(P.updatePipeline(state, pipe.id, { markets: ['US'] }), 'CURRENCY_LOCKED', '新建管线')
  assert.equal(P.pipelineById(state, pipe.id).currency, 'HKD')
})

s.test('updatePipeline: a structured pipeline can switch currency + markets atomically', () => {
  const state = freshState()
  const pipe = structuredOk(state, { symbols: ['700.HK'] })
  const result = ok(P.updatePipeline(state, pipe.id, { currency: 'USD', markets: 'US', symbols: ['AAPL.US'] }))
  assert.equal(result.pipeline.currency, 'USD')
  assert.deepEqual(result.pipeline.markets, ['US'])
  assert.deepEqual(result.pipeline.symbols, ['AAPL.US'])
})

s.test('updatePipeline: structured pipeline still has to satisfy currency ↔ markets', () => {
  const usdState = freshState()
  structuredOk(usdState)
  fails(P.updatePipeline(usdState, 'PL000001', { currency: 'USD' }), 'CURRENCY_MISMATCH', '结算币种')

  const marketState = freshState()
  structuredOk(marketState)
  fails(P.updatePipeline(marketState, 'PL000001', { markets: ['US'] }), 'CURRENCY_MISMATCH', '结算币种')

  const state = freshState()
  structuredOk(state)
  fails(P.updatePipeline(state, 'PL000001', { markets: [] }), 'BAD_MARKETS', '至少要有一个市场')
  fails(P.updatePipeline(state, 'PL000001', { markets: ['HK', 'JP'] }), 'BAD_MARKETS', '不认识的市场')
  fails(P.updatePipeline(state, 'PL000001', { currency: 'EUR' }), 'BAD_CURRENCY', 'currency 只能是')
})

s.test('updatePipeline: name rules (required, length, unique)', () => {
  const state = freshState()
  const first = createOk(state, { name: '一号' })
  createOk(state, { name: '二号' })
  fails(P.updatePipeline(state, first.id, { name: '' }), 'NAME_REQUIRED', '管线要有名字')
  fails(P.updatePipeline(state, first.id, { name: 'x'.repeat(41) }), 'NAME_TOO_LONG', '名字最多 40 字')
  fails(P.updatePipeline(state, first.id, { name: '二号' }), 'NAME_TAKEN', '已经有叫「二号」')
  assert.equal(ok(P.updatePipeline(state, first.id, { name: '一号' })).pipeline.name, '一号')
})

s.test('updatePipeline: pool rules (bad value, can never move pools)', () => {
  const state = freshState()
  const pipe = createOk(state)
  fails(P.updatePipeline(state, pipe.id, { pool: 'mid' }), 'BAD_POOL', 'short 或 long')
  fails(P.updatePipeline(state, pipe.id, { pool: 'long' }), 'POOL_LOCKED', '不能改挂')
  assert.equal(ok(P.updatePipeline(state, pipe.id, { pool: 'short' })).pipeline.pool, 'short')
})

s.test('updatePipeline: direction field validation', () => {
  const state = freshState()
  const pipe = createOk(state)
  fails(P.updatePipeline(state, pipe.id, { theme: 'x'.repeat(41) }), 'THEME_TOO_LONG', '方向说明最多 40 字')
  fails(P.updatePipeline(state, pipe.id, { kind: 'stock' }), 'BAD_KIND', 'kind 只能是')
  fails(P.updatePipeline(state, pipe.id, { riskLevel: 'lowish' }), 'BAD_RISK', 'riskLevel 只能是')
  // An empty theme is allowed (clears the direction string).
  assert.equal(ok(P.updatePipeline(state, pipe.id, { theme: '' })).pipeline.direction.theme, '')
})

s.test('updatePipeline: note / symbols validation', () => {
  const state = freshState()
  const pipe = createOk(state)
  fails(P.updatePipeline(state, pipe.id, { note: 'x'.repeat(201) }), 'NOTE_TOO_LONG', '备注最多 200 字')
  fails(
    P.updatePipeline(state, pipe.id, { symbols: Array.from({ length: 201 }, (_, i) => `${1000 + i}.HK`) }),
    'TOO_MANY_SYMBOLS',
    '最多 200 个',
  )
  fails(P.updatePipeline(state, pipe.id, { symbols: ['AAPL.US'] }), 'SYMBOL_OUTSIDE_MARKETS', '只开了 HK')
  const updated = ok(P.updatePipeline(state, pipe.id, { symbols: ['700.hk', '9988.HK', '700.HK'] })).pipeline
  assert.deepEqual(updated.symbols, ['700.HK', '9988.HK'])
})

s.test('updatePipeline: caps validation stays consistent with capital', () => {
  const state = freshState()
  const pipe = createOk(state)
  fails(P.updatePipeline(state, pipe.id, { caps: { maxNotional: 200000 } }), 'BAD_CAP', '不能超过管线资金')
  fails(P.updatePipeline(state, pipe.id, { caps: { maxOrderNotional: 200000 } }), 'BAD_CAP', '单笔上限')
  fails(P.updatePipeline(state, pipe.id, { caps: { maxDailyNotional: 500000 } }), 'BAD_CAP', '当日名义上限')
  fails(P.updatePipeline(state, pipe.id, { caps: { maxPositions: 0 } }), 'BAD_CAP', 'maxPositions 必须是正数')
  fails(P.updatePipeline(state, pipe.id, { caps: { maxDailyOrders: 101 } }), 'BAD_CAP', '最多 100 笔/天')
  // A partial caps patch is merged over the existing caps, not over defaults.
  const updated = ok(P.updatePipeline(state, pipe.id, { caps: { maxOrderNotional: 5000 } })).pipeline
  assert.equal(updated.caps.maxOrderNotional, 5000)
  assert.equal(updated.caps.maxNotional, 100000)
})

// ---------------------------------------------------------------------------
// enable/disable, remove, decision log
// ---------------------------------------------------------------------------

s.test('setPipelineEnabled toggles once and records a decision', () => {
  const state = freshState()
  const pipe = createOk(state)
  const off = P.setPipelineEnabled(state, pipe.id, false, { now: NOW + 500 })
  assert.equal(off.ok, true)
  assert.equal(off.changed, true)
  assert.equal(off.pipeline.enabled, false)
  assert.equal(off.pipeline.updatedAt, new Date(NOW + 500).toISOString())
  assert.equal(state.decisions.at(-1).action, 'disable')
  const again = P.setPipelineEnabled(state, pipe.id, false)
  assert.equal(again.ok, true)
  assert.equal(again.changed, false)
  assert.equal(state.decisions.length, 2)
  const on = P.setPipelineEnabled(state, pipe.id, true)
  assert.equal(on.changed, true)
  assert.equal(on.pipeline.enabled, true)
  assert.equal(state.decisions.at(-1).action, 'enable')
  fails(P.setPipelineEnabled(state, 'PL999999', true), 'PIPELINE_UNKNOWN', '没有管线')
})

s.test('removePipeline needs confirm="DELETE" and records the removed record', () => {
  const state = freshState()
  const pipe = createOk(state)
  fails(P.removePipeline(state, pipe.id), 'CONFIRM_REQUIRED', 'confirm="DELETE"')
  fails(P.removePipeline(state, pipe.id, { confirm: 'delete' }), 'CONFIRM_REQUIRED', 'confirm="DELETE"')
  fails(P.removePipeline(state, pipe.id, { confirm: 'DELETE ' }), 'CONFIRM_REQUIRED', 'confirm="DELETE"')
  fails(P.removePipeline(state, 'PL999999', { confirm: 'DELETE' }), 'PIPELINE_UNKNOWN', '没有管线')
  assert.equal(state.items.length, 1)
  const removed = ok(P.removePipeline(state, pipe.id, { confirm: 'DELETE', now: NOW + 9 }))
  assert.equal(removed.pipeline.id, 'PL000001')
  assert.equal(state.items.length, 0)
  const decision = state.decisions.at(-1)
  assert.equal(decision.action, 'remove')
  assert.equal(decision.before.id, 'PL000001')
  assert.equal(decision.at, new Date(NOW + 9).toISOString())
})

s.test('recentDecisions is newest-first, filterable and limited', () => {
  const state = freshState()
  createOk(state, { name: 'A' })
  createOk(state, { name: 'B' })
  P.updatePipeline(state, 'PL000001', { note: 'n' })
  const all = P.recentDecisions(state)
  assert.equal(all.length, 3)
  assert.equal(all[0].action, 'update')
  assert.equal(all[1].action, 'create')
  assert.equal(all[1].pipelineId, 'PL000002')
  assert.equal(all[2].pipelineId, 'PL000001')
  assert.equal(P.recentDecisions(state, { limit: 2 }).length, 2)
  const filtered = P.recentDecisions(state, { pipelineId: 'PL000002' })
  assert.equal(filtered.length, 1)
  assert.equal(filtered[0].pipelineId, 'PL000002')
  assert.deepEqual(P.recentDecisions(null), [])
})

// ---------------------------------------------------------------------------
// human-readable change log
// ---------------------------------------------------------------------------

s.test('describeChange reports every flat field with human labels', () => {
  const before = {
    theme: 'a',
    name: 'n1',
    kind: 'equity',
    riskLevel: 'low',
    capital: { amount: 100000, currency: 'HKD' },
    symbols: ['700.HK'],
    caps: { ...CAPS },
    enabled: true,
    note: '',
  }
  const after = {
    theme: 'b',
    name: 'n1',
    kind: 'bond',
    riskLevel: 'high',
    capital: { amount: 200000, currency: 'USD' },
    symbols: ['700.HK', '9988.HK'],
    caps: { ...CAPS, maxPositions: 3 },
    enabled: false,
    note: 'x',
  }
  const changes = P.describeChange(before, after)
  const map = Object.fromEntries(changes.map((row) => [row.field, row]))
  assert.equal(changes.length, 8) // name unchanged: direction + kind + risk + capital + symbols + caps + enabled + note
  // theme/kind/riskLevel are reported together as the pipeline's direction.
  assert.deepEqual(map.direction, {
    field: 'direction',
    label: '方向',
    from: 'a · 股票 · 低风险',
    to: 'b · 债券 · 高风险',
  })
  assert.deepEqual(map.kind, { field: 'kind', label: '资产类别', from: '股票', to: '债券' })
  assert.deepEqual(map.riskLevel, { field: 'riskLevel', label: '风险等级', from: '低风险', to: '高风险' })
  assert.deepEqual(map.capital, { field: 'capital', label: '资金', from: '100000 HKD', to: '200000 USD' })
  assert.deepEqual(map.symbols, {
    field: 'symbols',
    label: '白名单',
    from: '700.HK',
    to: '700.HK、9988.HK',
  })
  assert.equal(map.caps.from, '总额 100000，单笔 25000，每日 4 笔/50000，持仓 2')
  assert.equal(map.caps.to, '总额 100000，单笔 25000，每日 4 笔/50000，持仓 3')
  assert.equal(map.enabled.from, '启用')
  assert.equal(map.enabled.to, '停用')
  assert.deepEqual(map.note, { field: 'note', label: '备注', from: '（空）', to: 'x' })
  assert.deepEqual(P.describeChange(null, after), [])
  assert.deepEqual(P.describeChange(before, null), [])
})

s.test('describeChange truncates long whitelists and marks empty values', () => {
  const seven = Array.from({ length: 7 }, (_, i) => `${1000 + i}.HK`)
  const changes = P.describeChange({ symbols: [] }, { symbols: seven })
  assert.equal(changes.length, 1)
  assert.equal(changes[0].from, '（空）')
  assert.equal(changes[0].to, '1000.HK、1001.HK、1002.HK、1003.HK、1004.HK、1005.HK 等 7 个')
  const cleared = P.describeChange({ capital: { amount: 100, currency: 'HKD' }, caps: CAPS }, { capital: null, caps: null })
  assert.equal(cleared.find((row) => row.field === 'capital').to, '（无）')
  assert.equal(cleared.find((row) => row.field === 'caps').to, '（无）')
})

// Known defect (see final report): pipeline records keep theme/kind/riskLevel under
// `direction`, so describeChange — which looks at flat top-level fields — reports
// nothing for a pure direction change. Pinned here to document the gap.
s.test('describeChange reports a pure direction change on pipeline records', () => {
  const before = basePipe()
  const after = JSON.parse(JSON.stringify(before))
  after.direction = { theme: '换了方向', kind: 'bond', riskLevel: 'high' }
  const changes = P.describeChange(before, after)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].field, 'direction')
  assert.equal(changes[0].from, P.describeDirection(before.direction))
  assert.equal(changes[0].to, '换了方向 · 债券 · 高风险')
})

// ---------------------------------------------------------------------------
// pipelineExposure
// ---------------------------------------------------------------------------

s.test('pipelineExposure sums longs, shorts and resting buys of one pipeline', () => {
  const pipeline = basePipe()
  const paperState = {
    positions: {
      '700.HK': { symbol: '700.HK', quantity: 10, lastPrice: 400, pipeline: 'PL000001' },
      '9988.HK': { symbol: '9988.HK', quantity: 5, avgCost: 100, pipeline: 'PL000001' },
      '0005.HK': { symbol: '0005.HK', quantity: 7, lastPrice: 60, pipeline: 'PL000002' },
      '0001.HK': { symbol: '0001.HK', quantity: 2, lastPrice: 10, pipeline: 'PL000001', book: 'shadow' },
      '0002.HK': { symbol: '0002.HK', quantity: 0, lastPrice: 10, pipeline: 'PL000001' },
    },
    shorts: {
      '0005.HK': { symbol: '0005.HK', quantity: 3, avgPrice: 50, pipeline: 'PL000001' },
      '0006.HK': { symbol: '0006.HK', quantity: 9, avgPrice: 10, pipeline: 'PL000001', book: 'shadow' },
    },
    orders: [
      { id: 'P1', status: 'New', side: 'Buy', symbol: '700.HK', pipeline: 'PL000001', quantity: 2, limitPrice: 10 },
      { id: 'P2', status: 'New', side: 'Buy', symbol: '9988.HK', pipeline: 'PL000001', quantity: 1, notional: 123 },
      { id: 'P3', status: 'New', side: 'Buy', symbol: '0005.HK', pipeline: 'PL000001', quantity: 2 },
      { id: 'P4', status: 'New', side: 'Sell', symbol: '700.HK', pipeline: 'PL000001', quantity: 5, limitPrice: 400 },
      { id: 'P5', status: 'New', side: 'Buy', symbol: '700.HK', pipeline: 'PL000002', quantity: 5, limitPrice: 400 },
      { id: 'P6', status: 'Filled', side: 'Buy', symbol: '700.HK', pipeline: 'PL000001', quantity: 5, limitPrice: 400 },
    ],
  }
  const exposure = P.pipelineExposure(paperState, pipeline, { '0005.HK': { lastDone: 7 } })
  assert.equal(exposure.marketValue, 4000 + 500 + 150)
  assert.equal(exposure.quantity, 10 + 5 + 3)
  assert.deepEqual(exposure.positions, [
    { symbol: '700.HK', quantity: 10 },
    { symbol: '9988.HK', quantity: 5 },
    { symbol: '0005.HK', quantity: -3 },
  ])
  assert.equal(exposure.restingNotional, 20 + 123 + 14)
  assert.equal(exposure.restingCount, 3)
})

s.test('pipelineExposure of an empty book is all zeros', () => {
  assert.deepEqual(P.pipelineExposure(undefined, basePipe()), {
    marketValue: 0,
    quantity: 0,
    positions: [],
    restingNotional: 0,
    restingCount: 0,
  })
  assert.deepEqual(P.pipelineExposure({}, basePipe()), {
    marketValue: 0,
    quantity: 0,
    positions: [],
    restingNotional: 0,
    restingCount: 0,
  })
})

// ---------------------------------------------------------------------------
// checkPipeline — the hard caps
// ---------------------------------------------------------------------------

function check(order, extra = {}) {
  return P.checkPipeline({ pipeline: basePipe(), order, quote: null, paperState: {}, pendingTickets: [], daily: { count: 0, notional: 0 }, ...extra })
}

s.test('checkPipeline: ok buy in paper mode reports notional/reference/currency', () => {
  const result = ok(check({ symbol: '700.HK', side: 'Buy', quantity: 10, price: 400 }, { quote: { lastDone: 400 } }))
  assert.deepEqual(result, {
    ok: true,
    notional: 4000,
    reference: 400,
    currency: 'HKD',
    enforced: true,
    mode: 'paper',
  })
})

s.test('checkPipeline: reference price is conservative (max of limit and last for buys)', () => {
  // A buy limit far below market must still be valued at the market price.
  const lowLimit = ok(check({ symbol: '700.HK', side: 'Buy', quantity: 10, price: 100 }, { quote: { lastDone: 400 } }))
  assert.equal(lowLimit.reference, 400)
  assert.equal(lowLimit.notional, 4000)
  const highLimit = ok(check({ symbol: '700.HK', side: 'Buy', quantity: 10, price: 500 }, { quote: { lastDone: 400 } }))
  assert.equal(highLimit.reference, 500)
  const limitOnly = ok(check({ symbol: '700.HK', side: 'Buy', quantity: 10, price: 300 }))
  assert.equal(limitOnly.reference, 300)
})

s.test('checkPipeline: sell uses the limit (or last) price and is not budget-blocked', () => {
  const sell = ok(check({ symbol: '700.HK', side: 'Sell', quantity: 10, price: 300 }, { quote: { lastDone: 400 } }))
  assert.equal(sell.notional, 3000)
  assert.equal(sell.reference, 300)
  const sellAtMarket = ok(check({ symbol: '700.HK', side: 'Sell', quantity: 10 }, { quote: { lastDone: 400 } }))
  assert.equal(sellAtMarket.reference, 400)
})

s.test('checkPipeline: market, missing whitelist and non-whitelisted symbol are blocked', () => {
  fails(check({ symbol: 'AAPL.US', side: 'Buy', quantity: 1, price: 100 }), 'DIRECTION_BLOCKED', '只做 HK')
  fails(
    P.checkPipeline({ pipeline: basePipe({ symbols: [] }), order: { symbol: '700.HK', side: 'Buy', quantity: 1, price: 100 } }),
    'DIRECTION_UNSET',
    '白名单',
  )
  fails(check({ symbol: '0005.HK', side: 'Buy', quantity: 1, price: 100 }), 'DIRECTION_BLOCKED', '不在管线「港股半导体」的标的范围内')
})

s.test('checkPipeline: a pipeline with no markets defaults to HK', () => {
  const result = ok(
    P.checkPipeline({
      pipeline: basePipe({ markets: [] }),
      order: { symbol: '700.HK', side: 'Buy', quantity: 1, price: 100 },
      quote: { lastDone: 100 },
    }),
  )
  assert.equal(result.notional, 100)
})

s.test('checkPipeline: currency must match the pipeline', () => {
  const pipeline = basePipe({ currency: 'USD', markets: ['HK'], symbols: ['700.HK'] })
  fails(
    P.checkPipeline({ pipeline, order: { symbol: '700.HK', side: 'Buy', quantity: 1, price: 100 } }),
    'CURRENCY_MISMATCH',
    '只做 USD',
  )
})

s.test('checkPipeline: no price is not a free pass', () => {
  fails(check({ symbol: '700.HK', side: 'Buy', quantity: 10 }), 'NO_REFERENCE_PRICE', '算不出这笔的名义金额')
  fails(check({ symbol: '700.HK', side: 'Buy', quantity: 0, price: 400 }), 'NO_REFERENCE_PRICE', '名义金额')
  // A sell with neither a limit price nor a quote has nothing to price the order from.
  fails(check({ symbol: '700.HK', side: 'Sell', quantity: 10 }), 'NO_REFERENCE_PRICE', '算不出这笔的名义金额')
})

s.test('checkPipeline: per-order cap', () => {
  fails(
    check({ symbol: '700.HK', side: 'Buy', quantity: 100, price: 400 }, { quote: { lastDone: 400 } }),
    'PIPELINE_ORDER_CAP',
    '单笔上限 25000',
  )
  // A closing sell of a large position is exempt only via reduceRisk.
  fails(
    check({ symbol: '700.HK', side: 'Sell', quantity: 100, price: 400 }, { quote: { lastDone: 400 } }),
    'PIPELINE_ORDER_CAP',
    '单笔上限 25000',
  )
})

s.test('checkPipeline: daily count and daily notional caps', () => {
  fails(
    check({ symbol: '700.HK', side: 'Buy', quantity: 10, price: 400 }, { quote: { lastDone: 400 }, daily: { count: 4, notional: 0 } }),
    'PIPELINE_DAILY',
    '今天已经下了 4 笔，上限 4 笔',
  )
  fails(
    check(
      { symbol: '700.HK', side: 'Buy', quantity: 10, price: 400 },
      { quote: { lastDone: 400 }, daily: { count: 1, notional: 48000 } },
    ),
    'PIPELINE_DAILY',
    '今日名义金额 48000.00 + 本单 4000.00 超过上限 50000',
  )
})

s.test('checkPipeline: reduceRisk skips the risk-increasing caps but not the whitelist', () => {
  const big = { symbol: '700.HK', side: 'Buy', quantity: 200, price: 400 }
  const result = ok(check(big, { quote: { lastDone: 400 }, reduceRisk: true, daily: { count: 99, notional: 999999 } }))
  assert.equal(result.notional, 80000)
  // A stop-loss on a symbol that is no longer whitelisted is still refused.
  fails(check({ symbol: '0005.HK', side: 'Sell', quantity: 1, price: 100 }, { reduceRisk: true }), 'DIRECTION_BLOCKED', '不在管线')
})

s.test('checkPipeline: unlimited skips every size/daily/budget cap', () => {
  const result = ok(
    check(
      { symbol: '700.HK', side: 'Buy', quantity: 500, price: 400 },
      { quote: { lastDone: 400 }, unlimited: true, daily: { count: 99, notional: 999999 } },
    ),
  )
  assert.equal(result.notional, 200000)
})

s.test('checkPipeline: live mode does not pretend book caps are enforced', () => {
  const pipeline = basePipe({ caps: { ...CAPS, maxOrderNotional: 100000, maxDailyNotional: 500000 } })
  const result = ok(
    P.checkPipeline({
      pipeline,
      order: { symbol: '700.HK', side: 'Buy', quantity: 100, price: 400 },
      quote: { lastDone: 400 },
      paperState: { positions: { '700.HK': { quantity: 50, lastPrice: 400, pipeline: 'PL000002' } } },
      mode: 'live',
    }),
  )
  assert.equal(result.enforced, false)
  assert.equal(result.mode, 'live')
  assert.equal(result.notional, 40000)
  // The per-order cap still binds in live mode.
  fails(
    P.checkPipeline({
      pipeline: basePipe({ caps: { ...CAPS, maxOrderNotional: 10000 } }),
      order: { symbol: '700.HK', side: 'Buy', quantity: 100, price: 400 },
      quote: { lastDone: 400 },
      mode: 'live',
    }),
    'PIPELINE_ORDER_CAP',
    '单笔上限 10000',
  )
})

s.test('checkPipeline: total budget sums positions, resting orders and pending tickets', () => {
  const pipeline = basePipe()
  const order = { symbol: '700.HK', side: 'Buy', quantity: 50, price: 400 } // 20000, within per-order cap
  const held = { '9988.HK': { symbol: '9988.HK', quantity: 18, lastPrice: 5000, pipeline: 'PL000001' } } // 90000
  fails(
    P.checkPipeline({ pipeline, order, quote: { lastDone: 400 }, paperState: { positions: held } }),
    'PIPELINE_BUDGET',
    '总额度 100000',
  )
  const budgetError = P.checkPipeline({ pipeline, order, quote: { lastDone: 400 }, paperState: { positions: held } })
  assert.ok(budgetError.message.includes('持仓 90000.00'))
  assert.ok(budgetError.message.includes('本单 20000.00'))
  assert.ok(budgetError.message.includes('= 110000.00'))

  // Resting buys also reserve budget.
  fails(
    P.checkPipeline({
      pipeline,
      order,
      quote: { lastDone: 400 },
      paperState: {
        positions: held,
        orders: [{ status: 'New', side: 'Buy', symbol: '9988.HK', pipeline: 'PL000001', quantity: 1, limitPrice: 5000 }],
      },
    }),
    'PIPELINE_BUDGET',
    '挂单 5000.00',
  )

  // Pending approved *buy* tickets reserve budget; a pending sell releases it.
  fails(
    P.checkPipeline({
      pipeline,
      order,
      quote: { lastDone: 400 },
      paperState: { positions: held },
      pendingTickets: [{ id: 'T1', fields: { symbol: '0005.HK', side: 'Buy', notional: 10000 } }],
    }),
    'PIPELINE_BUDGET',
    '在途票据 10000.00',
  )
})

s.test('checkPipeline: a pending *sell* ticket does not consume buy budget', () => {
  // A sell ticket frees money; counting it as future exposure blocked buys that
  // that sell would have paid for.
  const result = ok(
    P.checkPipeline({
      pipeline: basePipe({ caps: { ...CAPS, maxOrderNotional: 100000 } }),
      order: { symbol: '700.HK', side: 'Buy', quantity: 50, price: 400 },
      quote: { lastDone: 400 },
      pendingTickets: [{ id: 'T1', fields: { symbol: '9988.HK', side: 'Sell', notional: 90000 } }],
    }),
  )
  assert.equal(result.notional, 20000)
})

s.test('checkPipeline: opening a short is charged against the total budget', () => {
  // Anything that is not an explicit reduce-risk order opens exposure, so a Sell
  // that opens a new short must consume caps.maxNotional like a buy does.
  const pipeline = basePipe({ caps: { ...CAPS, maxOrderNotional: 100000, maxDailyOrders: 10, maxDailyNotional: 400000 } })
  fails(
    P.checkPipeline({
      pipeline,
      order: { symbol: '700.HK', side: 'Sell', quantity: 25, price: 4000 },
      quote: { lastDone: 4000 },
      paperState: {
        positions: { '9988.HK': { symbol: '9988.HK', quantity: 10, lastPrice: 5000, pipeline: 'PL000001' } },
      },
    }),
    'PIPELINE_BUDGET',
    '总额度 100000',
  )
  // An explicit reduce-risk sell (closing) is still exempt.
  ok(
    P.checkPipeline({
      pipeline,
      order: { symbol: '700.HK', side: 'Sell', quantity: 25, price: 4000 },
      quote: { lastDone: 4000 },
      reduceRisk: true,
      paperState: {
        positions: { '9988.HK': { symbol: '9988.HK', quantity: 10, lastPrice: 5000, pipeline: 'PL000001' } },
      },
    }),
  )
})

s.test('checkPipeline: maxPositions blocks a new symbol but not adding to an existing one', () => {
  const pipeline = basePipe()
  const positions = {
    '9988.HK': { symbol: '9988.HK', quantity: 10, lastPrice: 400, pipeline: 'PL000001' },
    '0005.HK': { symbol: '0005.HK', quantity: 10, lastPrice: 100, pipeline: 'PL000001' },
  }
  fails(
    P.checkPipeline({ pipeline, order: { symbol: '700.HK', side: 'Buy', quantity: 10, price: 400 }, quote: { lastDone: 400 }, paperState: { positions } }),
    'PIPELINE_MAX_POSITIONS',
    '最多同时持有 2 个新仓，现在已有 2 个',
  )
  ok(
    P.checkPipeline({ pipeline, order: { symbol: '9988.HK', side: 'Buy', quantity: 10, price: 400 }, quote: { lastDone: 400 }, paperState: { positions } }),
  )
})

s.test('checkPipeline: pending tickets occupy position slots too', () => {
  const pipeline = basePipe()
  const paperState = { positions: { '9988.HK': { symbol: '9988.HK', quantity: 10, lastPrice: 400, pipeline: 'PL000001' } } }
  fails(
    P.checkPipeline({
      pipeline,
      order: { symbol: '700.HK', side: 'Buy', quantity: 10, price: 400 },
      quote: { lastDone: 400 },
      paperState,
      pendingTickets: [{ id: 'T1', fields: { symbol: '0005.HK', notional: 0 } }],
    }),
    'PIPELINE_MAX_POSITIONS',
    '现在已有 2 个',
  )
})

s.test('checkPipeline: one symbol, one pipeline (position / short / resting order conflicts)', () => {
  fails(
    P.checkPipeline({
      pipeline: basePipe(),
      order: { symbol: '700.HK', side: 'Buy', quantity: 10, price: 400 },
      quote: { lastDone: 400 },
      paperState: { positions: { '700.HK': { quantity: 10, pipeline: 'PL000002' } } },
    }),
    'PIPELINE_CONFLICT',
    '已经挂在管线 PL000002 上',
  )
  fails(
    P.checkPipeline({
      pipeline: basePipe(),
      order: { symbol: '700.HK', side: 'Buy', quantity: 10, price: 400 },
      quote: { lastDone: 400 },
      paperState: { shorts: { '700.HK': { quantity: 5, pipeline: 'PL000002' } } },
    }),
    'PIPELINE_CONFLICT',
    '空头挂在管线 PL000002 上',
  )
  fails(
    P.checkPipeline({
      pipeline: basePipe(),
      order: { symbol: '700.HK', side: 'Buy', quantity: 10, price: 400 },
      quote: { lastDone: 400 },
      paperState: { orders: [{ id: 'P000009', status: 'New', symbol: '700.HK', pipeline: 'PL000002', side: 'Sell' }] },
    }),
    'PIPELINE_CONFLICT',
    'P000009',
  )
  ok(
    P.checkPipeline({
      pipeline: basePipe(),
      order: { symbol: '700.HK', side: 'Buy', quantity: 10, price: 400 },
      quote: { lastDone: 400 },
      paperState: { positions: { '700.HK': { quantity: 10, lastPrice: 400, pipeline: 'PL000001' } } },
    }),
  )
})

s.test('checkPipeline: falls back to DEFAULT_CAPS when a record has no caps', () => {
  const pipeline = basePipe({ caps: null })
  fails(
    P.checkPipeline({ pipeline, order: { symbol: '700.HK', side: 'Buy', quantity: 100, price: 250 } }),
    'PIPELINE_ORDER_CAP',
    '单笔上限 20000',
  )
  ok(P.checkPipeline({ pipeline, order: { symbol: '700.HK', side: 'Buy', quantity: 10, price: 400 } }))
})

s.test('checkPipeline: an empty symbol is blocked before anything else', () => {
  fails(check({}), 'DIRECTION_BLOCKED', '只做 HK')
})

// ---------------------------------------------------------------------------
// capsByPool
// ---------------------------------------------------------------------------

s.test('capsByPool sums enabled pipeline caps per pool and currency', () => {
  const state = freshState()
  createOk(state, { name: '短线港股', pool: 'short', capital: 100000 })
  const usd = ok(
    P.createPipeline(
      state,
      { name: '短线美股', pool: 'short', capital: { amount: 50000, currency: 'USD' }, theme: '美股' },
      { now: NOW },
    ),
  ).pipeline
  ok(P.createPipeline(state, { name: '长线港股', pool: 'long', capital: 30000 }, { now: NOW }))
  assert.deepEqual(P.capsByPool(state), {
    short: { HKD: 100000, USD: 50000 },
    long: { HKD: 30000 },
  })
  P.setPipelineEnabled(state, usd.id, false)
  assert.deepEqual(P.capsByPool(state), { short: { HKD: 100000 }, long: { HKD: 30000 } })
  assert.deepEqual(P.capsByPool(freshState()), {})
})

await s.run()
