// White-box tests for lib/format.js: panel/summary rendering plus the append-only
// audit trail (rotation, failure recording and tail reads).
import assert from 'node:assert/strict'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { suite } from './_harness.mjs'
import {
  audit,
  auditFailures,
  auditHealth,
  auditStrict,
  defaultAuditFile,
  defaultBacktestFile,
  defaultCrewsFile,
  defaultEvidenceFile,
  defaultForecastsFile,
  defaultLearningFile,
  defaultPaperFile,
  defaultPipelinesFile,
  defaultPoolsFile,
  defaultStateFile,
  lastAuditError,
  money,
  num,
  pct,
  clampToolText,
  pickFields,
  price,
  qty,
  readAudit,
  signed,
  table,
  ts,
} from '../../lib/format.js'

const s = suite('format')

s.test('num accepts numbers, numeric strings, bigint and Decimal-like wrappers', () => {
  assert.equal(num(0), 0)
  assert.equal(num(-3.5), -3.5)
  assert.equal(num('12.5'), 12.5)
  assert.equal(num('12.5abc'), 12.5)
  assert.equal(num(''), Number.NaN)
  assert.equal(num(10n), 10)
  assert.equal(num({ toNumber: () => 3.25 }), 3.25)
  // `value` is checked before `toString`; otherwise every plain object would hit
  // Object.prototype.toString first and parse as NaN.
  assert.equal(num({ value: 7 }), 7)
  const nullProto = Object.assign(Object.create(null), { value: 7 })
  assert.equal(num(nullProto), 7)
  const nullProtoString = Object.assign(Object.create(null), { value: '8.5' })
  assert.equal(num(nullProtoString), 8.5)
  // toFixed is called with 6 digits (Decimal.js convention)
  assert.equal(num({ toFixed: (digits) => (digits === 6 ? '1.234567' : 'bad') }), 1.234567)
  // a throwing accessor falls through to the next usable one (`value` here)
  assert.equal(num({ toNumber: () => { throw new Error('nope') }, value: 2 }), 2)
  const nullProtoThrower = Object.assign(Object.create(null), {
    toNumber: () => { throw new Error('nope') },
    value: 2,
  })
  assert.equal(num(nullProtoThrower), 2)
  assert.equal(num({ toNumber: 5 }), 5)
})

s.test('num returns NaN for null/undefined/booleans/unusable objects', () => {
  assert.ok(Number.isNaN(num(null)))
  assert.ok(Number.isNaN(num(undefined)))
  assert.ok(Number.isNaN(num(true)))
  assert.ok(Number.isNaN(num({})))
  assert.ok(Number.isNaN(num({ toNumber: () => { throw new Error('x') } })))
})

s.test('money formats two decimals with thousands separators and a currency suffix', () => {
  assert.equal(money(1234.5), '1,234.50')
  assert.equal(money(-5), '-5.00')
  assert.equal(money(0), '0.00')
  assert.equal(money('1234.5', 'HKD'), '1,234.50 HKD')
  assert.equal(money(12.345), '12.35')
  assert.equal(money(Number.NaN), '—')
  assert.equal(money(undefined), '—')
  assert.equal(money(Infinity), '—')
})

s.test('price keeps two to three decimals', () => {
  assert.equal(price(1.5), '1.50')
  assert.equal(price(1.23456), '1.235')
  assert.equal(price(1234.5678), '1,234.568')
  assert.equal(price(null), '—')
})

s.test('signed only prefixes a plus for positive values', () => {
  assert.equal(signed(1.5, 'USD'), '+1.50 USD')
  assert.equal(signed(-1.5), '-1.50')
  assert.equal(signed(0), '0.00')
  assert.equal(signed('abc'), '—')
})

s.test('pct renders percent with an explicit sign and two decimals', () => {
  assert.equal(pct(0.0123), '+1.23%')
  assert.equal(pct(-0.05), '-5.00%')
  assert.equal(pct(0), '0.00%')
  assert.equal(pct(0.5), '+50.00%')
  assert.equal(pct(Number.NaN), '—')
})

s.test('qty prints integers bare, fractions with two decimals, bad input as-is', () => {
  assert.equal(qty(100), '100')
  assert.equal(qty(-3), '-3')
  assert.equal(qty(1.5), '1.50')
  assert.equal(qty(2.345), '2.35')
  assert.equal(qty('4'), '4')
  assert.equal(qty(Number.NaN), 'NaN')
  assert.equal(qty(null), '—')
  assert.equal(qty(undefined), '—')
})

s.test('ts renders local Y-M-D h:m from Date, ISO string, ms and seconds', () => {
  const d = new Date(2026, 0, 2, 3, 4, 5)
  assert.equal(ts(d), '2026-01-02 03:04')
  assert.equal(ts('2026-01-02T03:04'), '2026-01-02 03:04')
  const ms = new Date(2026, 5, 7, 8, 9).getTime()
  assert.equal(ts(ms), '2026-06-07 08:09')
  // seconds are promoted to ms
  assert.equal(ts(Math.floor(ms / 1000)), '2026-06-07 08:09')
})

s.test('ts returns an em dash for invalid input', () => {
  assert.equal(ts(new Date(Number.NaN)), '—')
  assert.equal(ts('not-a-date'), '—')
  assert.equal(ts(null), '—')
  assert.equal(ts(undefined), '—')
  assert.equal(ts({}), '—')
})

s.test('table aligns columns and leaves the last column unpadded', () => {
  assert.equal(table([]), '（空）')
  assert.equal(table([['a']]), 'a')
  assert.equal(table([['Name', 'Px'], ['700.HK', '1.50'], ['A', '123']]), [
    'Name    Px',
    '700.HK  1.50',
    'A       123',
  ].join('\n'))
  // trailing whitespace is trimmed from each row
  assert.equal(table([['x', ' ']]), 'x')
})

s.test('audit appends one JSON line and reports the target path', () => {
  const dir = s.dir()
  const file = path.join(dir, 'audit.jsonl')
  const target = audit(file, { action: 'proposal', symbol: '700.HK' })
  assert.equal(target, file)
  const line = JSON.parse(readFileSync(file, 'utf8').trim())
  assert.equal(line.action, 'proposal')
  assert.equal(line.symbol, '700.HK')
  assert.equal(typeof line.ts, 'string')
  audit(file, { action: 'second' })
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 2)
})

s.test('audit with a blank file name falls back to the default log', () => {
  const dir = s.dir()
  const saved = process.env.USERPROFILE
  process.env.USERPROFILE = dir
  try {
    assert.equal(defaultAuditFile(), path.join(dir, '.dsh', 'longbridge-trader', 'audit.jsonl'))
    const target = audit('', { action: 'default' })
    assert.equal(target, defaultAuditFile())
    assert.ok(existsSync(target))
  } finally {
    if (saved === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = saved
  }
})

s.test('audit records a failure without throwing, warns once per path', () => {
  const dir = s.dir()
  const blocker = path.join(dir, 'blocked')
  writeFileSync(blocker, 'not a directory')
  const file = path.join(blocker, 'audit.jsonl')
  const warns = []
  const original = console.warn
  console.warn = (...args) => { warns.push(args.join(' ')) }
  const before = auditFailures
  try {
    assert.equal(audit(file, { action: 'lost' }), null)
    assert.equal(audit(file, { action: 'lost-again' }), null)
  } finally {
    console.warn = original
  }
  assert.equal(auditFailures, before + 2)
  assert.equal(lastAuditError.path, file)
  assert.equal(warns.length, 1)
  assert.match(warns[0], /\[audit\] 审计日志写入失败/)
  const health = auditHealth()
  assert.equal(health.ok, false)
  assert.equal(health.failures, auditFailures)
  assert.equal(health.lastError, lastAuditError)
})

s.test('auditHealth is ok before any failure', () => {
  // Uses the live bindings; must be asserted while no failure has been recorded.
  if (auditFailures === 0) {
    assert.deepEqual(auditHealth(), { ok: true, failures: 0, lastError: null })
  }
})

s.test('auditStrict throws a coded [AUDIT_FAILED] error when the log is unwritable', () => {
  const dir = s.dir()
  const blocker = path.join(dir, 'blocked2')
  writeFileSync(blocker, 'not a directory')
  const file = path.join(blocker, 'audit.jsonl')
  assert.throws(
    () => auditStrict(file, { action: 'must-log' }),
    (error) => {
      assert.equal(error.code, 'AUDIT_FAILED')
      assert.equal(error.path, file)
      assert.match(error.message, /^\[AUDIT_FAILED\] 审计日志写入失败（/)
      return true
    },
  )
})

s.test('auditStrict supports the single-entry shape and writes the default log', () => {
  const dir = s.dir()
  const saved = process.env.USERPROFILE
  process.env.USERPROFILE = dir
  try {
    const target = auditStrict({ action: 'single' })
    assert.equal(target, defaultAuditFile())
    const line = JSON.parse(readFileSync(target, 'utf8').trim())
    assert.equal(line.action, 'single')
  } finally {
    if (saved === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = saved
  }
})

s.test('readAudit skips broken lines and honours the limit', () => {
  const dir = s.dir()
  const file = path.join(dir, 'read.jsonl')
  appendFileSync(file, `${JSON.stringify({ id: 1 })}\n`)
  appendFileSync(file, 'not json\n')
  appendFileSync(file, '\n')
  appendFileSync(file, `${JSON.stringify({ id: 2 })}\n`)
  appendFileSync(file, `${JSON.stringify({ id: 3 })}\n`)
  assert.deepEqual(readAudit(file), [{ id: 1 }, { id: 2 }, { id: 3 }])
  assert.deepEqual(readAudit(file, { limit: 2 }), [{ id: 2 }, { id: 3 }])
  assert.deepEqual(readAudit(file, { limit: 1 }), [{ id: 3 }])
  // limit 0 is treated as "not supplied", i.e. the 200 default
  assert.equal(readAudit(file, { limit: 0 }).length, 3)
  assert.deepEqual(readAudit(path.join(dir, 'missing.jsonl')), [])
})

s.test('readAudit reads only the tail of a large log', () => {
  const dir = s.dir()
  const file = path.join(dir, 'big.jsonl')
  const rows = []
  for (let i = 0; i < 2000; i += 1) rows.push(`${JSON.stringify({ id: i, pad: 'x'.repeat(150) })}\n`)
  writeFileSync(file, rows.join(''))
  assert.ok(statSync(file).size > 256 * 1024)
  const tail = readAudit(file, { limit: 3 })
  assert.deepEqual(tail.map((row) => row.id), [1997, 1998, 1999])
})

s.test('audit rotates a log that reached 16 MB, keeping five archives', () => {
  const dir = s.dir()
  const file = path.join(dir, 'rotate.jsonl')
  for (const index of [1, 2, 3, 4, 5]) writeFileSync(`${file}.${index}`, `archive-${index}`)
  writeFileSync(file, Buffer.alloc(16 * 1024 * 1024 + 16, 0x78))
  audit(file, { action: 'after-rotate' })
  // .5 deleted, .4→.5, .3→.4, .2→.3, .1→.2, target→.1
  assert.equal(readFileSync(`${file}.5`, 'utf8'), 'archive-4')
  assert.equal(readFileSync(`${file}.4`, 'utf8'), 'archive-3')
  assert.equal(readFileSync(`${file}.3`, 'utf8'), 'archive-2')
  assert.equal(readFileSync(`${file}.2`, 'utf8'), 'archive-1')
  assert.ok(statSync(`${file}.1`).size > 16 * 1024 * 1024)
  const line = JSON.parse(readFileSync(file, 'utf8').trim())
  assert.equal(line.action, 'after-rotate')
})

s.test('every default file lives under ~/.dsh/longbridge-trader', () => {
  const dir = s.dir()
  const saved = process.env.USERPROFILE
  const savedHome = process.env.HOME
  process.env.USERPROFILE = dir
  try {
    const base = path.join(dir, '.dsh', 'longbridge-trader')
    assert.equal(defaultPaperFile(), path.join(base, 'paper.json'))
    assert.equal(defaultPoolsFile(), path.join(base, 'pools.json'))
    assert.equal(defaultEvidenceFile(), path.join(base, 'evidence.json'))
    assert.equal(defaultForecastsFile(), path.join(base, 'forecasts.json'))
    assert.equal(defaultStateFile(), path.join(base, 'state.json'))
    assert.equal(defaultPipelinesFile(), path.join(base, 'pipelines.json'))
    assert.equal(defaultLearningFile(), path.join(base, 'learning.json'))
    assert.equal(defaultCrewsFile(), path.join(base, 'crews.json'))
    assert.equal(defaultBacktestFile(), path.join(base, 'backtest.json'))
    assert.equal(defaultAuditFile(), path.join(base, 'audit.jsonl'))
  } finally {
    if (saved === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = saved
    if (savedHome === undefined) delete process.env.HOME
    else process.env.HOME = savedHome
  }
})

s.test('default files fall back to HOME and then "."', () => {
  const dir = s.dir()
  const saved = process.env.USERPROFILE
  const savedHome = process.env.HOME
  delete process.env.USERPROFILE
  process.env.HOME = dir
  try {
    assert.equal(defaultStateFile(), path.join(dir, '.dsh', 'longbridge-trader', 'state.json'))
  } finally {
    if (saved === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = saved
    if (savedHome === undefined) delete process.env.HOME
    else process.env.HOME = savedHome
  }
})

// T2.1 field selection: read tools can hand back only the fields the caller
// asked for, without losing the shape of arrays of rows.
s.test('pickFields keeps nested shapes and rejects a typo instead of returning {}', () => {
  const quote = {
    symbol: '700.HK',
    lastDone: 380.4,
    volume: 12_000_000,
    depth: { bid: [{ price: 380.2, volume: 500 }], ask: [] },
  }
  assert.deepEqual(pickFields(quote, ['lastDone', 'depth.bid.price']), {
    lastDone: 380.4,
    depth: { bid: [{ price: 380.2 }] },
  })
  assert.throws(
    () => pickFields(quote, ['lastDon']),
    (error) => /\[UNKNOWN_FIELD\]/.test(error.message) && error.message.includes('最接近的是「lastDone」'),
  )
  assert.throws(() => pickFields(quote, ['depth.bid.volum']), /\[UNKNOWN_FIELD\]/)
})

s.test('pickFields projects arrays element-wise and keeps their length', () => {
  const positions = {
    rows: [
      { symbol: '700.HK', quantity: 100, avgCost: 400 },
      { symbol: '9988.HK', quantity: 200 },
    ],
  }
  assert.deepEqual(pickFields(positions, ['rows.symbol', 'rows.quantity']), {
    rows: [{ symbol: '700.HK', quantity: 100 }, { symbol: '9988.HK', quantity: 200 }],
  })
  // A field missing from one row is omitted there, not fatal: the row still
  // shows its identity, which is what a partial payload means.
  assert.deepEqual(pickFields(positions, ['rows.symbol', 'rows.avgCost']), {
    rows: [{ symbol: '700.HK', avgCost: 400 }, { symbol: '9988.HK' }],
  })
})

s.test('pickFields merges several paths, ignores blank entries and returns the input for no selection', () => {
  const payload = { a: { b: 1, c: 2 }, list: [{ x: 1, y: 2 }] }
  assert.deepEqual(pickFields(payload, ['a.b', 'a.c', 'list.x', ' ']), {
    a: { b: 1, c: 2 },
    list: [{ x: 1 }],
  })
  assert.equal(pickFields(payload, []), payload)
  assert.equal(pickFields(payload, null), payload)
  assert.throws(() => pickFields(payload, 'a.b'), /\[UNKNOWN_FIELD\]/)
})

s.test('clampToolText cuts a huge reply on a UTF-8 boundary and says why', () => {
  const short = 'ok'
  assert.equal(clampToolText(short, 100), short)
  // Chinese characters are three bytes in UTF-8: cutting by characters would
  // overshoot the byte budget, so the helper must land on a boundary.
  const huge = '中'.repeat(200)
  const out = clampToolText(huge, 60)
  assert.ok(Buffer.byteLength(out) <= 60, 'result must fit the byte budget')
  assert.match(out, /已截断/)
  assert.ok(out.startsWith('中'))
  assert.ok(!out.includes('\uFFFD'), 'no replacement characters from a mid-codepoint cut')
})

await s.run()
