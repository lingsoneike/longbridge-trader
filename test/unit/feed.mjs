// White-box tests for lib/feed.js — the public Tencent quote feed.
//
// Everything that touches the network is replaced by a fake fetch: no request
// leaves this process. The tests cover symbol mapping, the feed wire format,
// the quote-age clock rules, and every degradation path of fetchPublicQuotes
// (missing fetch, HTTP error, network error, abort/timeout, decode fallback).
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  FEED_SOURCE,
  FEED_TIMEOUT_MS,
  fetchPublicQuotes,
  fromFeedCode,
  parseFeedBody,
  parseFeedLine,
  quoteAgeMs,
  splitSymbol,
  toFeedCode,
} from '../../lib/feed.js'

const s = suite('feed')

// --- fixtures -------------------------------------------------------------

/** A Tencent ~-separated line: 45 empty slots, the documented ones filled in. */
function feedFields(overrides = {}) {
  const fields = new Array(45).fill('')
  fields[0] = '100'
  fields[1] = '腾讯控股'
  fields[2] = '00700'
  fields[3] = '320.0'
  fields[4] = '315.0'
  fields[5] = '316.0'
  fields[6] = '12345'
  fields[30] = '2026-11-28 15:59:00'
  fields[31] = '5.0'
  fields[32] = '1.59'
  fields[33] = '322.0'
  fields[34] = '313.0'
  for (const [index, value] of Object.entries(overrides)) fields[Number(index)] = value
  return fields
}

function feedLine(overrides = {}) {
  return feedFields(overrides).join('~')
}

function fakeResponse(body, { ok = true, status = 200 } = {}) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  return {
    ok,
    status,
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    },
  }
}

function fakeFetch(handler) {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url, init })
    return handler(url, init, calls)
  }
  impl.calls = calls
  return impl
}

/** Replace a writable global (fetch/TextDecoder) for one test, then restore it. */
async function withGlobal(name, value, fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, name)
  try {
    if (value === undefined) delete globalThis[name]
    else globalThis[name] = value
    return await fn()
  } finally {
    if (saved) Object.defineProperty(globalThis, name, saved)
    else delete globalThis[name]
  }
}

// --- constants ------------------------------------------------------------

s.test('constants: the feed identifies itself and default timeout is 8s', () => {
  assert.equal(FEED_SOURCE, 'public')
  assert.equal(FEED_TIMEOUT_MS, 8000)
})

// --- splitSymbol ----------------------------------------------------------

s.test('splitSymbol: splits a symbol into code and market', () => {
  assert.deepEqual(splitSymbol('700.HK'), { code: '700', market: 'HK' })
  assert.deepEqual(splitSymbol('600519.SH'), { code: '600519', market: 'SH' })
  assert.deepEqual(splitSymbol('000001.SZ'), { code: '000001', market: 'SZ' })
  assert.deepEqual(splitSymbol('aapl.us'), { code: 'AAPL', market: 'US' })
})

s.test('splitSymbol: trims and upper-cases, returns null for malformed input', () => {
  assert.deepEqual(splitSymbol('  700.hk  '), { code: '700', market: 'HK' })
  for (const bad of ['', '700', '700.HKX', '700.XX', 'HK', 'A.B.C.D', null, undefined, 700]) {
    assert.equal(splitSymbol(bad), null, String(bad))
  }
})

// --- toFeedCode / fromFeedCode -------------------------------------------

s.test('toFeedCode: Hong Kong codes are zero-padded to five digits', () => {
  assert.equal(toFeedCode('700.HK'), 'hk00700')
  assert.equal(toFeedCode('5.HK'), 'hk00005')
  assert.equal(toFeedCode('00005.HK'), 'hk00005')
})

s.test('toFeedCode: A-share codes are lower-cased market plus six digits', () => {
  assert.equal(toFeedCode('600519.SH'), 'sh600519')
  assert.equal(toFeedCode('000001.SZ'), 'sz000001')
})

s.test('toFeedCode: US codes keep dots and dashes', () => {
  assert.equal(toFeedCode('AAPL.US'), 'usAAPL')
  assert.equal(toFeedCode('BRK.B.US'), 'usBRK.B')
})

s.test('toFeedCode: out-of-shape codes are null', () => {
  for (const bad of [
    '123456.HK', // more than five digits
    'ABCDE.HK', // not a number
    '60051.SH', // not six digits
    'AAPL', // no market
    '700.XX', // unknown market
    '',
    null,
  ]) {
    assert.equal(toFeedCode(bad), null, String(bad))
  }
  // A dotted "US" code that starts with a digit is rejected by the US rule.
  assert.equal(toFeedCode('123.HK.US'), null)
})

s.test('fromFeedCode: feed codes map back to our symbols', () => {
  assert.equal(fromFeedCode('hk00700'), '700.HK')
  assert.equal(fromFeedCode('hk00005'), '5.HK')
  assert.equal(fromFeedCode('HK00700'), '700.HK')
  assert.equal(fromFeedCode('sh600519'), '600519.SH')
  assert.equal(fromFeedCode('sz000001'), '000001.SZ')
  assert.equal(fromFeedCode('usAAPL'), 'AAPL.US')
  // The prefix is matched before the ticker, so "usapl" is us + "apl".
  assert.equal(fromFeedCode('usapl'), 'APL.US')
  assert.equal(fromFeedCode('usBRK.B'), 'BRK.B.US')
})

s.test('fromFeedCode: malformed codes are null', () => {
  for (const bad of ['', 'hk', 'xx123', 'hkabc', 'us!!', null, undefined, 123]) {
    assert.equal(fromFeedCode(bad), null, String(bad))
  }
  // "hk0" keeps the zero because the strip only drops zeros followed by a digit.
  assert.equal(fromFeedCode('hk0'), '0.HK')
})

// --- parseFeedLine --------------------------------------------------------

s.test('parseFeedLine: a full Hong Kong line becomes a quote', () => {
  assert.deepEqual(parseFeedLine('hk00700', feedLine()), {
    symbol: '700.HK',
    name: '腾讯控股',
    lastDone: 320,
    prevClose: 315,
    open: 316,
    high: 322,
    low: 313,
    volume: 12345,
    change: 5,
    changePct: 1.59,
    currency: 'HKD',
    market: 'HK',
    lotSize: null,
    status: null,
    halted: null,
    quotedAt: '2026-11-28T07:59:00.000Z',
    quotedAtSource: 'exchange',
    timestamp: Date.UTC(2026, 10, 28, 7, 59, 0),
    source: 'public',
  })
})

s.test('parseFeedLine: Shanghai and Shenzhen volume is converted from lots to shares', () => {
  const sh = parseFeedLine('sh600519', feedLine({ 2: '600519', 6: '1000' }))
  assert.equal(sh.symbol, '600519.SH')
  assert.equal(sh.market, 'SH')
  assert.equal(sh.currency, 'CNH')
  assert.equal(sh.volume, 100_000)
  const sz = parseFeedLine('sz000001', feedLine({ 2: '000001', 6: '25' }))
  assert.equal(sz.market, 'SZ')
  assert.equal(sz.volume, 2_500)
})

s.test('parseFeedLine: US lines use the New York clock and USD', () => {
  const us = parseFeedLine('usAAPL', feedLine({ 2: 'AAPL', 30: '2026-11-28 09:30:00' }))
  assert.equal(us.symbol, 'AAPL.US')
  assert.equal(us.currency, 'USD')
  assert.equal(us.timestamp, Date.UTC(2026, 10, 28, 14, 30, 0))
  assert.equal(us.quotedAt, '2026-11-28T14:30:00.000Z')
})

s.test('parseFeedLine: 14-digit and slash-separated timestamps are normalised', () => {
  const compact = parseFeedLine('hk00700', feedLine({ 30: '20261128155900' }))
  assert.equal(compact.quotedAt, '2026-11-28T07:59:00.000Z')
  const slashed = parseFeedLine('hk00700', feedLine({ 30: '2026/11/28 15:59:00' }))
  assert.equal(slashed.quotedAt, '2026-11-28T07:59:00.000Z')
  // A human-readable but unparsable clock stays text and yields no timestamp.
  const text = parseFeedLine('hk00700', feedLine({ 30: 'yesterday' }))
  assert.equal(text.quotedAt, 'yesterday')
  assert.equal(text.timestamp, null)
  assert.equal(text.quotedAtSource, null)
})

s.test('parseFeedLine: no clock at all means quotedAt null and no source', () => {
  const quote = parseFeedLine('hk00700', feedLine({ 30: '' }))
  assert.equal(quote.quotedAt, null)
  assert.equal(quote.timestamp, null)
  assert.equal(quote.quotedAtSource, null)
})

s.test('parseFeedLine: unknown feed code, short lines and non-positive lastDone are null', () => {
  assert.equal(parseFeedLine('xx00700', feedLine()), null)
  assert.equal(parseFeedLine('hk00700', '1~name~code'), null)
  assert.equal(parseFeedLine('hk00700', ''), null)
  assert.equal(parseFeedLine('hk00700', null), null)
  assert.equal(parseFeedLine('hk00700', feedLine({ 3: '0' })), null)
  assert.equal(parseFeedLine('hk00700', feedLine({ 3: '-1' })), null)
  assert.equal(parseFeedLine('hk00700', feedLine({ 3: 'abc' })), null)
  assert.equal(parseFeedLine('hk00700', feedLine({ 3: '' })), null)
})

s.test('parseFeedLine: numeric fields are numbers and blank ones stay null', () => {
  const quote = parseFeedLine('hk00700', feedLine({ 4: '', 5: '', 6: '', 31: '', 32: '', 33: '', 34: '' }))
  // An empty cell means "unknown": Number('') is 0, which used to render a
  // missing prevClose as a -100% move, so finite() now returns null for blanks.
  assert.equal(quote.prevClose, null)
  assert.equal(quote.open, null)
  assert.equal(quote.volume, null)
  assert.equal(quote.change, null)
  assert.equal(quote.changePct, null)
  // high/low go through the same finite() helper, so a blank cell is null too.
  assert.equal(quote.high, null)
  assert.equal(quote.low, null)
  assert.equal(quote.lastDone, 320)
})

s.test('parseFeedLine: names are trimmed and the feed code is case-insensitive', () => {
  const quote = parseFeedLine('HK00700', feedLine({ 1: '  腾讯控股  ' }))
  assert.equal(quote.symbol, '700.HK')
  assert.equal(quote.name, '腾讯控股')
})

// --- quoteAgeMs -----------------------------------------------------------

const BASE = Date.UTC(2026, 10, 28, 8, 0, 0)

s.test('quoteAgeMs: no quote is null', () => {
  assert.equal(quoteAgeMs(null, BASE), null)
  assert.equal(quoteAgeMs(undefined, BASE), null)
})

s.test('quoteAgeMs: a finite timestamp is the age itself', () => {
  assert.equal(quoteAgeMs({ timestamp: BASE }, BASE + 5000), 5000)
  assert.equal(quoteAgeMs({ timestamp: BASE }, BASE), 0)
})

s.test('quoteAgeMs: small clock skew into the future clamps to 0, large skew is unknown', () => {
  assert.equal(quoteAgeMs({ timestamp: BASE }, BASE - 60_000), 0)
  assert.equal(quoteAgeMs({ timestamp: BASE }, BASE - 120_000), 0, 'the boundary contains')
  assert.equal(quoteAgeMs({ timestamp: BASE }, BASE - 120_001), null, 'more than 2 min ahead is a bug')
  assert.equal(quoteAgeMs({ timestamp: BASE }, Number.NaN), null)
})

s.test('quoteAgeMs: a zero timestamp falls back to quotedAt', () => {
  assert.equal(quoteAgeMs({ timestamp: 0, quotedAt: '2026-11-28 15:59:00', market: 'HK' }, BASE), 60_000)
  assert.equal(quoteAgeMs({ timestamp: 0 }), null)
})

s.test('quoteAgeMs: quotedAt is parsed with the marketed clock', () => {
  // HK 15:59 == 07:59Z; now is 08:00Z, so the quote is one minute old.
  const hk = { quotedAt: '2026-11-28 15:59:00' }
  assert.equal(quoteAgeMs(hk, BASE, { market: 'HK' }), 60_000)
  assert.equal(quoteAgeMs({ ...hk, market: 'HK' }, BASE), 60_000)
  assert.equal(quoteAgeMs({ ...hk, symbol: '700.HK' }, BASE), 60_000)
  // US 09:30 == 14:30Z; one minute later is 14:31Z.
  const us = { quotedAt: '2026-11-28 09:30:00', symbol: 'AAPL.US' }
  assert.equal(quoteAgeMs(us, Date.UTC(2026, 10, 28, 14, 31, 0)), 60_000)
  // An explicit market option wins over quote.market.
  assert.equal(quoteAgeMs({ ...hk, market: 'US' }, BASE, { market: 'HK' }), 60_000)
})

s.test('quoteAgeMs: missing or unparsable clocks are unknown', () => {
  assert.equal(quoteAgeMs({ quotedAt: '' }, BASE), null)
  assert.equal(quoteAgeMs({ quotedAt: '   ' }, BASE), null)
  assert.equal(quoteAgeMs({ quotedAt: 'not-a-time' }, BASE), null)
})

// --- parseFeedBody --------------------------------------------------------

s.test('parseFeedBody: parses every payload and reports the unusable ones', () => {
  const body = [
    `v_hk00700="${feedLine()}"`,
    `v_sh600519="${feedLine({ 2: '600519', 3: '1700', 6: '10' })}"`,
    `v_hk00000="${feedLine({ 2: '00000', 3: '0' })}"`, // lastDone 0 -> unusable
    'garbage;',
    '',
  ].join(';')
  const { quotes, missing } = parseFeedBody(body)
  assert.deepEqual(
    quotes.map((quote) => quote.symbol),
    ['700.HK', '600519.SH'],
  )
  assert.equal(quotes[1].volume, 1000)
  assert.deepEqual(missing, ['hk00000'])
})

s.test('parseFeedBody: empty and junk input yields empty arrays', () => {
  for (const text of ['', null, undefined, 'no payload here', 'v_hk00700=unquoted']) {
    assert.deepEqual(parseFeedBody(text), { quotes: [], missing: [] }, String(text))
  }
})

// --- fetchPublicQuotes: pure decisions -----------------------------------

s.test('fetchPublicQuotes: no supported symbols returns immediately, without fetching', async () => {
  let called = 0
  const impl = fakeFetch(() => {
    called += 1
    return fakeResponse('')
  })
  const result = await fetchPublicQuotes(['BAD', '700.XX', '', '   '], { fetchImpl: impl })
  assert.equal(called, 0)
  assert.deepEqual(result.quotes, [])
  assert.deepEqual(result.unsupported, ['BAD', '700.XX'])
  assert.deepEqual(result.missing, [])
  assert.deepEqual(result.missingDetail, [
    { symbol: 'BAD', reason: 'UNSUPPORTED' },
    { symbol: '700.XX', reason: 'UNSUPPORTED' },
  ])
})

s.test('fetchPublicQuotes: an empty or missing symbol list is a no-op', async () => {
  let called = 0
  const impl = fakeFetch(() => {
    called += 1
    return fakeResponse('')
  })
  for (const symbols of [[], undefined, null]) {
    const result = await fetchPublicQuotes(symbols, { fetchImpl: impl })
    assert.deepEqual(result, { quotes: [], unsupported: [], missing: [], missingDetail: [] })
  }
  assert.equal(called, 0)
})

s.test('fetchPublicQuotes: no fetch at all is FEED_UNAVAILABLE', async () => {
  await withGlobal('fetch', undefined, async () => {
    await assert.rejects(fetchPublicQuotes(['700.HK']), (error) => {
      assert.equal(error.message, '当前运行环境没有 fetch，无法使用公开行情。')
      assert.equal(error.code, 'FEED_UNAVAILABLE')
      return true
    })
  })
  // An explicit fetchImpl still works when the global is missing.
  const impl = fakeFetch(() => fakeResponse(`v_hk00700="${feedLine()}"`))
  const result = await fetchPublicQuotes(['700.HK'], { fetchImpl: impl })
  assert.equal(result.quotes.length, 1)
})

s.test('fetchPublicQuotes: dedupes and normalises symbols before building the URL', async () => {
  const body = `v_hk00700="${feedLine()}";v_hk00005="${feedLine({ 2: '00005', 3: '60' })}"`
  const impl = fakeFetch(() => fakeResponse(body))
  const result = await fetchPublicQuotes([' 700.hk ', '700.HK', '5.HK', '00005.HK'], { fetchImpl: impl })
  assert.equal(impl.calls.length, 1)
  assert.equal(impl.calls[0].url, 'https://qt.gtimg.cn/q=hk00700,hk00005')
  assert.equal(impl.calls[0].init.headers.accept, '*/*')
  assert.equal(impl.calls[0].init.headers['user-agent'], 'longbridge-trader/0.3 (deepseek-harness)')
  assert.ok(impl.calls[0].init.signal instanceof AbortSignal)
  // Both spellings of the same Hong Kong code are expanded to the requested form.
  assert.deepEqual(result.quotes.map((quote) => quote.symbol).sort(), ['00005.HK', '5.HK', '700.HK'])
  assert.deepEqual(result.missing, [])
})

s.test('fetchPublicQuotes: a successful response fills quotes, missing and missingDetail', async () => {
  const body = `v_hk00700="${feedLine()}";v_sh600519="${feedLine({ 2: '600519', 3: '1700', 6: '10' })}"`
  const impl = fakeFetch(() => fakeResponse(body))
  const result = await fetchPublicQuotes(['700.HK', '600519.SH', 'AAPL.US'], { fetchImpl: impl })
  assert.deepEqual(result.quotes.map((quote) => quote.symbol), ['700.HK', '600519.SH'])
  assert.deepEqual(result.unsupported, [])
  assert.deepEqual(result.missing, ['AAPL.US'])
  assert.deepEqual(result.missingDetail, [{ symbol: 'AAPL.US', reason: 'NO_DATA' }])
  assert.equal(result.quotes[1].volume, 1000)
})

s.test('fetchPublicQuotes: supported symbols mixed with unsupported ones report both', async () => {
  const impl = fakeFetch(() => fakeResponse(`v_hk00700="${feedLine()}"`))
  const result = await fetchPublicQuotes(['BAD', '700.HK', 'NOPE.US'], { fetchImpl: impl })
  assert.deepEqual(result.unsupported, ['BAD'])
  assert.deepEqual(result.missing, ['NOPE.US'])
  assert.deepEqual(result.missingDetail, [
    { symbol: 'BAD', reason: 'UNSUPPORTED' },
    { symbol: 'NOPE.US', reason: 'NO_DATA' },
  ])
})

// --- fetchPublicQuotes: failure paths ------------------------------------

s.test('fetchPublicQuotes: a non-ok HTTP response is FEED_UNAVAILABLE', async () => {
  for (const response of [fakeResponse('', { ok: false, status: 500 }), { ok: false, status: 429 }]) {
    const impl = fakeFetch(() => response)
    await assert.rejects(fetchPublicQuotes(['700.HK'], { fetchImpl: impl }), (error) => {
      assert.equal(error.code, 'FEED_UNAVAILABLE')
      assert.equal(error.message, `公开行情接口返回 ${response.status}。`)
      return true
    })
  }
})

s.test('fetchPublicQuotes: a null response is FEED_UNAVAILABLE with 无响应', async () => {
  const impl = fakeFetch(() => null)
  await assert.rejects(fetchPublicQuotes(['700.HK'], { fetchImpl: impl }), (error) => {
    assert.equal(error.code, 'FEED_UNAVAILABLE')
    assert.equal(error.message, '公开行情接口返回 无响应。')
    return true
  })
})

s.test('fetchPublicQuotes: a network error is wrapped but keeps the message', async () => {
  const impl = fakeFetch(() => {
    throw new Error('getaddrinfo ENOTFOUND qt.gtimg.cn')
  })
  await assert.rejects(fetchPublicQuotes(['700.HK'], { fetchImpl: impl }), (error) => {
    assert.equal(error.code, 'FEED_UNAVAILABLE')
    assert.equal(error.message, '公开行情请求失败：getaddrinfo ENOTFOUND qt.gtimg.cn')
    return true
  })
})

s.test('fetchPublicQuotes: an AbortError becomes FEED_TIMEOUT with the configured timeout', async () => {
  const impl = fakeFetch(() => {
    const error = new Error('aborted')
    error.name = 'AbortError'
    throw error
  })
  await assert.rejects(fetchPublicQuotes(['700.HK'], { fetchImpl: impl, timeoutMs: 2500 }), (error) => {
    assert.equal(error.code, 'FEED_TIMEOUT')
    assert.equal(error.message, '公开行情请求超时（2500ms）。')
    return true
  })
})

s.test('fetchPublicQuotes: an already-classified FEED_UNAVAILABLE error passes through unchanged', async () => {
  const original = Object.assign(new Error('already classified'), { code: 'FEED_UNAVAILABLE' })
  const impl = fakeFetch(() => {
    throw original
  })
  await assert.rejects(fetchPublicQuotes(['700.HK'], { fetchImpl: impl }), (error) => {
    assert.equal(error, original)
    return true
  })
})

s.test('fetchPublicQuotes: the timeout timer actually aborts a hanging fetch and clears', async () => {
  const impl = fakeFetch(
    (url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      }),
  )
  // The module unrefs its timeout, so a ref'd keep-alive timer is needed for the
  // abort to fire before the process would otherwise exit.
  const keepAlive = setInterval(() => {}, 100)
  try {
    await assert.rejects(fetchPublicQuotes(['700.HK'], { fetchImpl: impl, timeoutMs: 1000 }), (error) => {
      assert.equal(error.code, 'FEED_TIMEOUT')
      assert.equal(error.message, '公开行情请求超时（1000ms）。')
      return true
    })
  } finally {
    clearInterval(keepAlive)
  }
})

// --- fetchPublicQuotes: decoding -----------------------------------------

s.test('fetchPublicQuotes: the GBK body is decoded through TextDecoder(gbk)', async () => {
  // "腾讯控股" in GBK, so the name only survives when the GBK decoder is used.
  const gbkName = Buffer.from([0xcc, 0xda, 0xd1, 0xb6, 0xbf, 0xd8, 0xb9, 0xc9])
  const fields = feedFields({ 1: '@NAME@' })
  const parts = []
  fields.forEach((field, index) => {
    if (index > 0) parts.push(Buffer.from('~'))
    parts.push(index === 1 ? gbkName : Buffer.from(field, 'utf8'))
  })
  const body = Buffer.concat([Buffer.from('v_hk00700="'), ...parts, Buffer.from('"')])
  const impl = fakeFetch(() => fakeResponse(body))
  const result = await fetchPublicQuotes(['700.HK'], { fetchImpl: impl })
  assert.equal(result.quotes.length, 1)
  assert.equal(result.quotes[0].name, '腾讯控股')
})

s.test('fetchPublicQuotes: a decoder without GBK support falls back to UTF-8', async () => {
  const RealTextDecoder = globalThis.TextDecoder
  class GbkMissingDecoder {
    constructor(label) {
      this.inner = label.toLowerCase() === 'gbk' ? null : new RealTextDecoder(label)
    }
    decode(bytes) {
      if (!this.inner) throw new Error('gbk not available')
      return this.inner.decode(bytes)
    }
  }
  const impl = fakeFetch(() =>
    fakeResponse(`v_hk00700="${feedLine({ 1: '腾讯控股' })}"`),
  )
  await withGlobal('TextDecoder', GbkMissingDecoder, async () => {
    const result = await fetchPublicQuotes(['700.HK'], { fetchImpl: impl })
    assert.equal(result.quotes.length, 1)
    assert.equal(result.quotes[0].name, '腾讯控股')
  })
})

s.test('fetchPublicQuotes: the global fetch is used when no fetchImpl is given', async () => {
  const impl = fakeFetch(() => fakeResponse(`v_hk00700="${feedLine()}"`))
  await withGlobal('fetch', impl, async () => {
    const result = await fetchPublicQuotes(['700.HK'])
    assert.equal(result.quotes.length, 1)
    assert.equal(impl.calls.length, 1)
  })
})

await s.run()
