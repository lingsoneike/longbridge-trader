// White-box tests for lib/cli.js: process invocation, multi-document JSON parsing,
// quote/kline/order normalization, and the batch-quote fallback logic.
// Every CLI call is faked through the injected `exec` hook, so nothing hits the
// network or a real broker.
import assert from 'node:assert/strict'
import path from 'node:path'
import { suite } from './_harness.mjs'
import {
  CLI_SOURCE,
  cliAssets,
  cliCandidates,
  cliCheck,
  cliKlineHistory,
  cliKlines,
  cliOrderCancel,
  cliOrderExecute,
  cliOrderList,
  cliOrderPreview,
  cliPeriod,
  cliPositions,
  cliQuotes,
  cliQuoteScan,
  cliStatic,
  currencyOf,
  findCli,
  normalizeCandleRows,
  normalizeQuoteRows,
  orderArgs,
  parseCliJson,
  resetCliCache,
  runCli,
} from '../../lib/cli.js'

const s = suite('cli')

const NOW = Date.UTC(2026, 0, 5, 4, 0, 0)

/** Records exec calls and answers with a JSON string (or an object to stringify). */
function fakeExec(handler) {
  const calls = []
  const exec = (bin, argv, options) => {
    calls.push({ bin, argv, options })
    const result = handler(argv, calls.length)
    if (result instanceof Error) throw result
    return typeof result === 'string' ? result : JSON.stringify(result)
  }
  return { exec, calls, options: { binary: 'fake-longbridge', exec } }
}

function quoteRow(overrides = {}) {
  return {
    symbol: '700.HK',
    last: '300.5',
    prev_close: 298,
    open: 299,
    high: 301,
    low: 297,
    volume: '1000',
    turnover: 300000,
    change_value: '2.5',
    change_percentage: '0.84',
    lot_size: '100',
    status: 'Normal',
    ...overrides,
  }
}

s.test('CLI_SOURCE identifies the data source', () => {
  assert.equal(CLI_SOURCE, 'cli')
})

s.test('cliCandidates puts the env override first and knows the usual installs', () => {
  const list = cliCandidates({ LONGBRIDGE_CLI: 'C:\\tools\\longbridge.exe', USERPROFILE: 'C:\\Users\\Z' })
  assert.equal(list[0], 'C:\\tools\\longbridge.exe')
  assert.equal(list.length, 6)
  assert.ok(list.includes(path.join('C:\\Users\\Z', 'scoop', 'shims', 'longbridge.exe')))
  assert.ok(list.includes(path.join('C:\\Users\\Z', 'scoop', 'apps', 'longbridge', 'current', 'longbridge.exe')))
  assert.ok(list.includes('C:\\Program Files\\Longbridge\\longbridge.exe'))
  assert.ok(list.includes(path.join('C:\\Users\\Z', '.local', 'bin', 'longbridge')))
  assert.ok(list.includes('/usr/local/bin/longbridge'))
  // HOME is used when USERPROFILE is absent
  const home = cliCandidates({ HOME: '/home/z' })
  assert.equal(home[0], path.join('/home/z', 'scoop', 'shims', 'longbridge.exe'))
  assert.equal(home.length, 5)
})

s.test('findCli caches, refreshes and tolerates a throwing exists()', () => {
  resetCliCache()
  try {
    const env = { LONGBRIDGE_CLI: 'C:\\cli.exe', USERPROFILE: 'C:\\U' }
    assert.equal(findCli({ env, exists: (p) => p === 'C:\\cli.exe' }), 'C:\\cli.exe')
    // cached: neither env nor exists is consulted again
    assert.equal(findCli({ env: {}, exists: () => false }), 'C:\\cli.exe')
    assert.equal(findCli({ env, exists: (p) => p === 'C:\\cli.exe', refresh: true }), 'C:\\cli.exe')
    // a throwing exists() is treated as "not here"
    assert.equal(
      findCli({ env: { LONGBRIDGE_CLI: 'a', USERPROFILE: '' }, refresh: true, exists: (p) => { if (p === 'a') throw new Error('x'); return p === '/usr/local/bin/longbridge' } }),
      '/usr/local/bin/longbridge',
    )
    resetCliCache()
    assert.equal(findCli({ env: { USERPROFILE: 'C:\\none' }, exists: () => false }), null)
    resetCliCache()
  } finally {
    resetCliCache()
  }
})

s.test('runCli calls the binary with --format json and parses stdout', () => {
  const fake = fakeExec(() => ({ ok: 1 }))
  const result = runCli(['quote', '700.HK'], fake.options)
  assert.deepEqual(result, { ok: 1 })
  assert.equal(fake.calls.length, 1)
  const call = fake.calls[0]
  assert.equal(call.bin, 'fake-longbridge')
  assert.deepEqual(call.argv, ['quote', '700.HK', '--format', 'json'])
  assert.equal(call.options.encoding, 'utf8')
  assert.equal(call.options.timeout, 25000)
  assert.equal(call.options.windowsHide, true)
  assert.equal(call.options.maxBuffer, 24 * 1024 * 1024)
})

s.test('runCli honours a custom timeout', () => {
  const fake = fakeExec(() => ({}))
  runCli(['check'], { ...fake.options, timeoutMs: 1234 })
  assert.equal(fake.calls[0].options.timeout, 1234)
})

s.test('runCli reports a missing CLI without running anything', () => {
  resetCliCache()
  try {
    // Prime the module cache with "no binary found". The real install is present
    // on this machine, so the filesystem cannot be used to simulate a miss.
    assert.equal(findCli({ env: {}, exists: () => false }), null)
    assert.throws(
      () => runCli(['check'], { exec: () => { throw new Error('must not run') } }),
      (error) => {
        assert.equal(error.code, 'CLI_MISSING')
        assert.equal(
          error.message,
          '没有找到 longbridge 命令行（CLI）。装好后可用 lb_status 确认；也可用 LONGBRIDGE_CLI 环境变量指定路径。',
        )
        return true
      },
    )
  } finally {
    resetCliCache()
  }
})

s.test('runCli rejects empty stdout', () => {
  const fake = fakeExec(() => '   \n')
  assert.throws(() => runCli(['quote', '700.HK'], fake.options), (error) => {
    assert.equal(error.code, 'CLI_BAD_JSON')
    assert.equal(error.message, 'longbridge quote 700.HK 没有输出。')
    return true
  })
})

s.test('runCli maps killed/ETIMEDOUT/SIGTERM to CLI_TIMEOUT', () => {
  for (const thrown of [
    Object.assign(new Error('killed'), { killed: true }),
    Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
    Object.assign(new Error('signal'), { signal: 'SIGTERM' }),
  ]) {
    const fake = fakeExec(() => thrown)
    assert.throws(() => runCli(['quote', '700.HK'], { ...fake.options, timeoutMs: 777 }), (error) => {
      assert.equal(error.code, 'CLI_TIMEOUT')
      assert.equal(error.message, 'longbridge quote 超时（777ms）。')
      assert.equal(error.cause, thrown)
      return true
    })
  }
})

s.test('runCli reports stderr detail, filtering the harmless warning line', () => {
  const thrown = Object.assign(new Error('exit'), {
    status: 2,
    stderr: [
      'Warning: Failed to create log directory',
      'line one',
      'Warning: Failed to create another dir',
      'line two',
      'line three',
      'line four',
    ].join('\n'),
  })
  const fake = fakeExec(() => thrown)
  assert.throws(() => runCli(['order', 'buy', '700.HK', '100'], fake.options), (error) => {
    assert.equal(error.code, 'CLI_FAILED')
    assert.equal(error.message, 'longbridge order buy 700.HK 100 失败：line two line three line four。')
    assert.equal(error.status, 2)
    return true
  })
})

s.test('runCli reports the exit code when stderr has nothing useful', () => {
  const thrown = Object.assign(new Error('exit'), { status: 3, stderr: 'Warning: Failed to create dir\n' })
  const fake = fakeExec(() => thrown)
  assert.throws(() => runCli(['check'], fake.options), (error) => {
    assert.equal(error.code, 'CLI_FAILED')
    assert.equal(error.message, 'longbridge check 失败（退出码 3）。')
    assert.equal(error.status, 3)
    return true
  })
  const noStatus = Object.assign(new Error('exit'), {})
  const fake2 = fakeExec(() => noStatus)
  assert.throws(() => runCli(['check'], fake2.options), (error) => {
    assert.equal(error.message, 'longbridge check 失败（退出码 ?）。')
    assert.equal(error.status, null)
    return true
  })
})

s.test('parseCliJson handles a single value, logs and multiple documents', () => {
  assert.deepEqual(parseCliJson('{"a":1}'), { a: 1 })
  assert.deepEqual(parseCliJson('log line\n{"a":1}', 'quote'), { a: 1 })
  assert.deepEqual(parseCliJson('{"a":1}{"b":2}'), { b: 2 })
  assert.deepEqual(parseCliJson('[{"a":1}]'), [{ a: 1 }])
  assert.deepEqual(parseCliJson('{"a":{"b":[1,2]}}'), { a: { b: [1, 2] } })
  // braces inside strings do not confuse the scanner
  assert.deepEqual(parseCliJson('{"a":"}"}'), { a: '}' })
  assert.deepEqual(parseCliJson('{"a":"x\\"y"}'), { a: 'x"y' })
})

s.test('parseCliJson turns an inline CLI error document into CLI_ERROR', () => {
  const text = '[{"symbol":"700.HK"}]\n{"error":"token expired"}'
  assert.throws(() => parseCliJson(text, 'quote 700.HK'), (error) => {
    assert.equal(error.code, 'CLI_ERROR')
    assert.equal(error.detail, 'token expired')
    assert.match(error.message, /^longbridge quote 700\.HK 返回错误（token expired）：/)
    return true
  })
})

s.test('parseCliJson treats code >= 400 as an error and ignores lower codes', () => {
  assert.throws(() => parseCliJson('{"code":401001,"message":"expired"}', 'check'), (error) => {
    assert.equal(error.code, 'CLI_ERROR')
    assert.equal(error.detail, 'code=401001 expired')
    return true
  })
  assert.throws(() => parseCliJson('{"code":400}'), (error) => error.detail === 'code=400')
  assert.deepEqual(parseCliJson('{"code":399,"ok":true}'), { code: 399, ok: true })
  assert.throws(() => parseCliJson('{"code":"403","message":"nope"}'), (error) => error.detail === 'code=403 nope')
})

s.test('parseCliJson rejects non-JSON text with the raw prefix', () => {
  assert.throws(() => parseCliJson('not json', 'quote 700.HK'), (error) => {
    assert.equal(error.code, 'CLI_BAD_JSON')
    assert.equal(error.message, 'longbridge quote 700.HK 的输出不是 JSON：not json')
    return true
  })
  assert.throws(() => parseCliJson('oops', ''), (error) => error.message === 'longbridge 的输出不是 JSON：oops')
  assert.throws(() => parseCliJson('{"a":', 'x'), (error) => {
    assert.equal(error.code, 'CLI_BAD_JSON')
    assert.match(error.message, /的输出不是 JSON：\{"a":$/)
    return true
  })
})

s.test('parseCliJson rescans past a log fragment that only looks like JSON', () => {
  // `{bad}` starts like a document but is not valid JSON: the scanner skips it.
  assert.deepEqual(parseCliJson('{bad} {"a":1}'), { a: 1 })
})

s.test('currencyOf maps exchange suffixes to the booking currency', () => {
  assert.equal(currencyOf('700.HK'), 'HKD')
  assert.equal(currencyOf('aapl.us'), 'USD')
  assert.equal(currencyOf('600519.SH'), 'CNH')
  assert.equal(currencyOf('000001.SZ'), 'CNH')
  assert.equal(currencyOf('D05.SG'), 'SGD')
  assert.equal(currencyOf('BTCUSDT'), 'USD')
  assert.equal(currencyOf(''), 'USD')
  assert.equal(currencyOf(null), 'USD')
})

s.test('normalizeQuoteRows maps every field and stamps the fetch time', () => {
  const quotes = normalizeQuoteRows(
    [
      quoteRow(),
      quoteRow({ symbol: '', last: 1 }),
    ],
    { now: NOW },
  )
  assert.equal(quotes.length, 1)
  assert.deepEqual(quotes[0], {
    symbol: '700.HK',
    lastDone: 300.5,
    prevClose: 298,
    open: 299,
    high: 301,
    low: 297,
    volume: 1000,
    turnover: 300000,
    change: 2.5,
    changePct: 0.84,
    status: 'Normal',
    halted: false,
    market: 'HK',
    lotSize: 100,
    currency: 'HKD',
    quotedAt: new Date(NOW).toISOString(),
    quotedAtSource: 'fetch',
    timestamp: NOW,
    source: 'cli',
  })
})

s.test('normalizeQuoteRows handles statuses, lot sizes and unknown markets', () => {
  const [halted, missing, sh, weird] = normalizeQuoteRows(
    [
      quoteRow({ symbol: '5.HK', status: 'HALTED' }),
      quoteRow({ symbol: '5.HK', status: null }),
      quoteRow({ symbol: '600519.SH', status: '', lot_size: 0 }),
      quoteRow({ symbol: 'ABC', lot_size: 2.5, last: null }),
    ],
    { now: NOW },
  )
  assert.equal(halted.halted, true)
  assert.equal(missing.status, null)
  assert.equal(missing.halted, null)
  assert.equal(sh.status, null)
  assert.equal(sh.halted, null)
  assert.equal(sh.lotSize, null)
  assert.equal(sh.market, 'SH')
  assert.equal(sh.currency, 'CNH')
  assert.equal(weird.market, null)
  assert.equal(weird.lotSize, null)
  // Number(null) is 0: a null quote value becomes 0, not null
  assert.equal(weird.lastDone, 0)
})

s.test('normalizeQuoteRows falls back to Date.now for an invalid now', () => {
  const before = Date.now()
  const [quote] = normalizeQuoteRows([quoteRow()], { now: 'not-a-number' })
  assert.ok(quote.timestamp >= before && quote.timestamp <= Date.now())
  assert.equal(quote.quotedAt, new Date(quote.timestamp).toISOString())
  assert.deepEqual(normalizeQuoteRows(null), [])
  assert.deepEqual(normalizeQuoteRows('nope'), [])
})

s.test('normalizeCandleRows parses timestamps and drops rows without a close', () => {
  const candles = normalizeCandleRows([
    { time: '2026-01-05T00:00:00.000Z', open: '1', high: '2', low: '0.5', close: '1.5', volume: '10', turnover: '15' },
    { open: 1, close: 'bad' },
    { close: 0 },
  ])
  assert.equal(candles.length, 2)
  assert.deepEqual(candles[0], {
    timestamp: Date.parse('2026-01-05T00:00:00.000Z'),
    open: 1,
    high: 2,
    low: 0.5,
    close: 1.5,
    volume: 10,
    turnover: 15,
  })
  assert.deepEqual(candles[1], { timestamp: null, open: null, high: null, low: null, close: 0, volume: null, turnover: null })
  assert.deepEqual(normalizeCandleRows('nope'), [])
})

s.test('cliPeriod maps every supported period and defaults to day', () => {
  for (const [input, expected] of [
    ['day', 'day'],
    ['week', 'week'],
    ['month', 'month'],
    ['year', 'year'],
    ['min1', '1m'],
    ['MIN5', '5m'],
    ['min15', '15m'],
    ['min30', '30m'],
    ['min60', '1h'],
    ['hour', 'day'],
    ['', 'day'],
    [undefined, 'day'],
    [null, 'day'],
  ]) {
    assert.equal(cliPeriod(input), expected, `cliPeriod(${String(input)})`)
  }
})

s.test('cliKlines builds the command and clamps count/period/adjust', () => {
  const rows = [{ time: '2026-01-05T00:00:00.000Z', close: 1 }]
  const fake = fakeExec(() => rows)
  const candles = cliKlines('700.hk', { period: 'min60', count: 5000, adjust: 'forward' }, fake.options)
  assert.deepEqual(candles[0].close, 1)
  assert.deepEqual(fake.calls[0].argv, [
    'kline', '700.HK', '--period', '1h', '--count', '1000', '--adjust', 'forward', '--format', 'json',
  ])
  // defaults: day / 100 / none
  cliKlines('5.HK', {}, fake.options)
  assert.deepEqual(fake.calls[1].argv, [
    'kline', '5.HK', '--period', 'day', '--count', '100', '--adjust', 'none', '--format', 'json',
  ])
  // lower bound of the count clamp
  cliKlines('5.HK', { count: 0 }, fake.options)
  assert.equal(fake.calls[2].argv[5], '1')
})

s.test('cliKlineHistory passes the date range through', () => {
  const fake = fakeExec(() => [])
  cliKlineHistory('700.HK', { start: '2026-01-01', end: '2026-02-01', period: 'week', adjust: 'forward' }, fake.options)
  assert.deepEqual(fake.calls[0].argv, [
    'kline', 'history', '700.HK', '--start', '2026-01-01', '--end', '2026-02-01',
    '--period', 'week', '--adjust', 'forward', '--format', 'json',
  ])
})

s.test('cliStatic keys rows by symbol and derives missing currencies', () => {
  const fake = fakeExec(() => [
    { symbol: '700.hk', name: '腾讯', lot_size: '100', eps: '1.5', bps: '2.5', dividend: '3.5' },
    { symbol: 'AAPL.US', lot_size: 0 },
  ])
  const out = cliStatic(['700.hk', 'aapl.us'], fake.options)
  assert.deepEqual(fake.calls[0].argv, ['static', '700.HK', 'AAPL.US', '--format', 'json'])
  assert.deepEqual(out['700.HK'], { name: '腾讯', currency: 'HKD', lotSize: 100, eps: 1.5, bps: 2.5, dividend: 3.5 })
  assert.deepEqual(out['AAPL.US'], { name: null, currency: 'USD', lotSize: null, eps: null, bps: null, dividend: null })
  const empty = fakeExec(() => ({ not: 'an array' }))
  assert.deepEqual(cliStatic(['700.HK'], empty.options), {})
  assert.deepEqual(cliStatic(null, empty.options), {})
  assert.deepEqual(empty.calls[1].argv, ['static', '--format', 'json'])
})

s.test('cliCheck exposes the session token and data region', () => {
  const fake = fakeExec(() => ({ session: { token: 'tok' }, dc_region: 'HK' }))
  assert.deepEqual(cliCheck(fake.options), { token: 'tok', region: 'HK', raw: { session: { token: 'tok' }, dc_region: 'HK' } })
  const empty = fakeExec(() => ({}))
  assert.deepEqual(cliCheck(empty.options), { token: null, region: null, raw: {} })
})

s.test('cliPositions normalizes rows and defaults quantities to 0', () => {
  const fake = fakeExec(() => [
    { symbol: '700.hk', name: '腾讯', quantity: '100', available: '80', cost_price: '250.5' },
    { symbol: 'AAPL.US' },
  ])
  assert.deepEqual(cliPositions(fake.options), [
    { symbol: '700.HK', name: '腾讯', quantity: 100, available: 80, costPrice: 250.5, currency: 'HKD' },
    { symbol: 'AAPL.US', name: null, quantity: 0, available: 0, costPrice: null, currency: 'USD' },
  ])
  const empty = fakeExec(() => null)
  assert.deepEqual(cliPositions(empty.options), [])
})

s.test('cliAssets keys balances by currency', () => {
  const fake = fakeExec(() => [
    { currency: 'hkd', net_assets: '1000', total_cash: '500', buy_power: '800', risk_level: 'medium' },
    { currency: 'usd' },
  ])
  assert.deepEqual(cliAssets(fake.options), {
    HKD: { netAssets: 1000, cash: 500, buyPower: 800, riskLevel: 'medium' },
    USD: { netAssets: null, cash: null, buyPower: null, riskLevel: null },
  })
  const empty = fakeExec(() => ({}))
  assert.deepEqual(cliAssets(empty.options), {})
})

s.test('orderArgs builds the exact order command', () => {
  assert.deepEqual(orderArgs({ side: 'BUY', symbol: '700.hk', quantity: 100, price: 300.5, orderType: 'lo', remark: 'note' }), [
    'order', 'buy', '700.HK', '100', '--price', '300.500', '--order-type', 'LO', '--remark', 'note',
  ])
  // no finite price / no optional fields
  assert.deepEqual(orderArgs({ side: 'sell', symbol: '5.hk', quantity: '200', price: 'abc' }), ['order', 'sell', '5.HK', '200'])
  // remark is capped at 255 chars
  const long = orderArgs({ side: 'buy', symbol: '5.HK', quantity: 1, remark: 'x'.repeat(300) })
  assert.equal(long[long.length - 1].length, 255)
  // execution code is appended last
  assert.deepEqual(orderArgs({ side: 'buy', symbol: '5.HK', quantity: 1, price: 1 }, 'CODE'), [
    'order', 'buy', '5.HK', '1', '--price', '1.000', '--execute', 'CODE',
  ])
})

s.test('cliOrderPreview normalizes the dry-run response', () => {
  const fake = fakeExec(() => ({
    dry_run: false,
    confirmation_code: 123456,
    last_price: '300.5',
    estimated_amount: 30050,
    symbol: '700.hk',
    quantity: '100',
    price: '300.5',
    order_type: 'LO',
  }))
  const preview = cliOrderPreview({ side: 'buy', symbol: '700.HK', quantity: 100, price: 300.5, orderType: 'LO' }, fake.options)
  assert.deepEqual(fake.calls[0].argv, ['order', 'buy', '700.HK', '100', '--price', '300.500', '--order-type', 'LO', '--format', 'json'])
  assert.equal(preview.dryRun, false)
  assert.equal(preview.code, '123456')
  assert.equal(preview.lastPrice, 300.5)
  assert.equal(preview.estimatedAmount, 30050)
  assert.equal(preview.symbol, '700.HK')
  assert.equal(preview.quantity, 100)
  assert.equal(preview.price, 300.5)
  assert.equal(preview.orderType, 'LO')
  // an empty response still means "dry run with nothing to report"
  const empty = fakeExec(() => ({}))
  const bare = cliOrderPreview({ side: 'buy', symbol: '5.HK', quantity: 1 }, empty.options)
  assert.equal(bare.dryRun, true)
  assert.equal(bare.code, null)
  assert.equal(bare.symbol, null)
  assert.equal(bare.orderType, null)
})

s.test('cliOrderExecute only accepts a real submission', () => {
  const ok = fakeExec(() => ({ order_id: 98765, dry_run: false }))
  assert.deepEqual(cliOrderExecute({ side: 'buy', symbol: '700.HK', quantity: 100, price: 300 }, 'CODE', ok.options), {
    orderId: '98765',
    raw: { order_id: 98765, dry_run: false },
  })
  assert.deepEqual(ok.calls[0].argv, ['order', 'buy', '700.HK', '100', '--price', '300.000', '--execute', 'CODE', '--format', 'json'])
  for (const response of [{ dry_run: true }, { submitted: false }]) {
    const fake = fakeExec(() => response)
    assert.throws(
      () => cliOrderExecute({ side: 'buy', symbol: '700.HK', quantity: 100 }, 'CODE', fake.options),
      (error) => {
        assert.equal(error.code, 'CLI_NOT_SUBMITTED')
        assert.equal(error.message, 'CLI 仍然返回模拟结果（dry_run），订单没有真正提交。')
        return true
      },
    )
  }
})

s.test('cliOrderCancel and cliOrderList build their command lines', () => {
  const fake = fakeExec(() => ({ ok: true }))
  assert.deepEqual(cliOrderCancel('ORD1', {}, fake.options), { ok: true })
  assert.deepEqual(fake.calls[0].argv, ['order', 'cancel', 'ORD1', '--format', 'json'])
  cliOrderCancel(42, { executeCode: 'X' }, fake.options)
  assert.deepEqual(fake.calls[1].argv, ['order', 'cancel', '42', '--execute', 'X', '--format', 'json'])

  const list = fakeExec(() => [{ symbol: '700.HK' }])
  assert.deepEqual(cliOrderList({}, list.options), [{ symbol: '700.HK' }])
  assert.deepEqual(list.calls[0].argv, ['order', '--format', 'json'])
  cliOrderList({ history: true, symbol: '700.hk', start: '2026-01-01' }, list.options)
  assert.deepEqual(list.calls[1].argv, ['order', '--history', '--start', '2026-01-01', '--symbol', '700.HK', '--format', 'json'])
  const empty = fakeExec(() => ({ not: 'array' }))
  assert.deepEqual(cliOrderList({}, empty.options), [])
})

s.test('cliQuoteScan rejects bad symbols without calling the CLI', () => {
  const fake = fakeExec(() => { throw new Error('must not run') })
  const scan = cliQuoteScan(['BAD', '', 'has space', null], fake.options)
  assert.deepEqual(scan.quotes, [])
  assert.deepEqual(scan.missing, [
    { symbol: 'BAD', reason: 'BAD_SYMBOL' },
    { symbol: 'HAS SPACE', reason: 'BAD_SYMBOL' },
  ])
  assert.equal(fake.calls.length, 0)
})

s.test('cliQuoteScan dedupes and uppercases a batch', () => {
  const fake = fakeExec((argv) => argv.slice(1, -2).map((symbol) => quoteRow({ symbol })))
  const scan = cliQuoteScan(['700.hk', ' 700.HK ', '5.hk'], fake.options)
  assert.deepEqual(scan.quotes.map((quote) => quote.symbol), ['700.HK', '5.HK'])
  assert.deepEqual(scan.missing, [])
  assert.deepEqual(fake.calls[0].argv, ['quote', '700.HK', '5.HK', '--format', 'json'])
})

s.test('cliQuoteScan retries singly and keeps per-symbol failure reasons', () => {
  const fake = fakeExec((argv, call) => {
    // The batch call succeeds but the CLI reports an error document for the batch.
    if (call === 1) return '{"error":"batch failed"}'
    const symbol = argv[1]
    if (symbol === '5.HK') return []
    throw Object.assign(new Error('timeout'), { killed: true })
  })
  const scan = cliQuoteScan(['700.HK', '5.HK'], fake.options)
  assert.deepEqual(scan.quotes, [])
  assert.deepEqual(scan.missing, [
    { symbol: '700.HK', reason: 'CLI_TIMEOUT', message: 'longbridge quote 超时（25000ms）。' },
    { symbol: '5.HK', reason: 'NO_DATA' },
  ])
  assert.equal(fake.calls.length, 3)
})

s.test('cliQuoteScan reports the reason directly for a single-symbol batch', () => {
  const fake = fakeExec(() => '')
  const scan = cliQuoteScan(['700.HK'], fake.options)
  assert.deepEqual(scan.missing, [
    { symbol: '700.HK', reason: 'BAD_RESPONSE', message: 'longbridge quote 700.HK 没有输出。' },
  ])
})

s.test('cliQuoteScan accepts a zero-normalized symbol and flags absent ones', () => {
  const normalized = fakeExec(() => [quoteRow({ symbol: '5.HK' })])
  assert.deepEqual(cliQuoteScan(['0005.HK'], normalized.options).missing, [])
  const partial = fakeExec((argv) => argv.slice(1, -2).filter((symbol) => symbol !== '5.HK').map((symbol) => quoteRow({ symbol })))
  assert.deepEqual(cliQuoteScan(['700.HK', '5.HK'], partial.options).missing, [{ symbol: '5.HK', reason: 'NO_DATA' }])
})

s.test('cliQuoteScan caps one CLI call at 50 symbols', () => {
  const symbols = Array.from({ length: 52 }, (_, i) => `S${i}.HK`)
  const fake = fakeExec((argv) => argv.slice(1, -2).map((symbol) => quoteRow({ symbol })))
  const scan = cliQuoteScan(symbols, fake.options)
  assert.equal(fake.calls.length, 1)
  assert.equal(fake.calls[0].argv.length, 1 + 50 + 2)
  assert.equal(scan.quotes.length, 50)
  assert.deepEqual(scan.missing, [
    { symbol: 'S50.HK', reason: 'NOT_REQUESTED' },
    { symbol: 'S51.HK', reason: 'NOT_REQUESTED' },
  ])
})

s.test('cliQuoteScan folds an unclassified CLI failure into NO_DATA', () => {
  const fake = fakeExec(() => { throw new Error('exit 3') })
  const scan = cliQuoteScan(['700.HK'], fake.options)
  assert.deepEqual(scan.missing, [
    { symbol: '700.HK', reason: 'NO_DATA', message: 'longbridge quote 700.HK 失败（退出码 ?）。' },
  ])
})

s.test('cliQuotes returns quotes, or throws the first hard failure', () => {
  const ok = fakeExec(() => [quoteRow({ symbol: '700.HK' })])
  assert.equal(cliQuotes(['700.HK'], ok.options).length, 1)
  // only NO_DATA / BAD_SYMBOL: no throw, empty result
  const none = fakeExec(() => [])
  assert.deepEqual(cliQuotes(['700.HK', 'BAD'], none.options), [])
  // a hard failure (timeout) is surfaced with its message
  const hard = fakeExec(() => { throw Object.assign(new Error('killed'), { killed: true }) })
  assert.throws(() => cliQuotes(['700.HK'], hard.options), (error) => {
    assert.equal(error.code, 'CLI_TIMEOUT')
    assert.equal(error.message, 'longbridge quote 超时（25000ms）。')
    return true
  })
})

s.test('cliQuotes reports CLI_MISSING when no binary is installed', () => {
  resetCliCache()
  try {
    assert.equal(findCli({ env: {}, exists: () => false }), null)
    assert.throws(
      () => cliQuotes(['700.HK'], { exec: () => { throw new Error('must not run') } }),
      (error) => error.code === 'CLI_MISSING',
    )
  } finally {
    resetCliCache()
  }
})

await s.run()
