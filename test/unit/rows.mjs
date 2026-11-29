// White-box tests for lib/rows.js: column picking and positional field maps.
// These are the helpers behind lb_positions / lb_orders / lb_quote `fields`.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import {
  ORDER_FIELD_INDEX,
  POSITION_COLUMNS,
  QUOTE_FIELD_INDEX,
  filterOrderRows,
  filterQuoteRows,
  pickColumns,
  positionsTable,
} from '../../lib/rows.js'

const s = suite('rows')

s.test('pickColumns: absent fields keep every column, in declaration order', () => {
  assert.deepEqual(pickColumns(POSITION_COLUMNS, undefined, '持仓'), POSITION_COLUMNS)
  assert.deepEqual(pickColumns(POSITION_COLUMNS, null, '持仓'), POSITION_COLUMNS)
  assert.deepEqual(pickColumns(POSITION_COLUMNS, [], '持仓'), POSITION_COLUMNS)
  assert.deepEqual(pickColumns(POSITION_COLUMNS, ['  '], '持仓'), POSITION_COLUMNS)
})

s.test('pickColumns: output follows the requested order, de-duplicates and trims', () => {
  const picked = pickColumns(POSITION_COLUMNS, ['symbol', ' quantity ', 'symbol', 'side'], '持仓')
  assert.deepEqual(picked.map((column) => column.key), ['symbol', 'quantity', 'side'])
})

s.test('pickColumns: unknown or non-array fields are errors naming what is available', () => {
  assert.throws(() => pickColumns(POSITION_COLUMNS, 'symbol', '持仓'), /\[UNKNOWN_FIELD\] fields 必须是字符串数组/)
  assert.throws(() => pickColumns(POSITION_COLUMNS, ['symbol', 'nope'], '持仓'), (error) => {
    assert.match(error.message, /持仓没有字段「nope」/)
    assert.match(error.message, /symbol、symbolName、side、quantity/)
    return true
  })
})

s.test('positionsTable: empty book is a sentence, not an empty header', () => {
  assert.equal(positionsTable([]), '（空仓）')
})

s.test('positionsTable: default columns render direction, size and money fields', () => {
  const text = positionsTable([
    { symbol: 'AAPL.US', symbolName: 'Apple', quantity: 10, avgCost: 100, lastPrice: 110, marketValue: 1100, unrealizedPnl: 100, unrealizedPct: 10, currency: 'USD' },
    { symbol: '700.HK', quantity: -200, avgCost: 300, currency: 'HKD' },
  ])
  assert.match(text, /代码\s+名称\s+方向\s+数量\s+成本\s+现价\s+市值\s+浮动盈亏/)
  assert.match(text, /AAPL\.US\s+Apple\s+多\s+10\s+100\.00\s+110\.00/)
  assert.match(text, /700\.HK\s+700\.HK\s+空\s+200/)
})

s.test('positionsTable: fields trim columns and keep the requested order', () => {
  const text = positionsTable([{ symbol: 'AAPL.US', quantity: 10 }], ['side', 'symbol'])
  const header = text.split('\n')[0]
  assert.match(header, /方向\s+代码/)
  assert.ok(!header.includes('数量'))
  assert.match(text, /多\s+AAPL\.US/)
})

s.test('positionsTable: a bad field surfaces the same UNKNOWN_FIELD error', () => {
  assert.throws(() => positionsTable([{ symbol: 'AAPL.US' }], ['bogus']), /持仓没有字段「bogus」/)
})

s.test('filterOrderRows: no fields keeps every row untouched', () => {
  const rows = [['id', 'symbol'], ['o1', 'AAPL.US']]
  assert.deepEqual(filterOrderRows(rows, null, 'paper'), rows)
  assert.deepEqual(filterOrderRows(rows, [], 'paper'), rows)
})

s.test('filterOrderRows: each venue keeps its own column indexes', () => {
  const paper = [['id', 'symbol', 'side'], ['p1', 'AAPL.US', 'buy']]
  assert.deepEqual(filterOrderRows(paper, ['symbol', 'id'], 'paper'), [['symbol', 'id'], ['AAPL.US', 'p1']])
  const broker = [['id', 'symbol', 'side', 'quantity', 'price', 'status', 'time', 'remark'], ['b1', '700.HK', 'sell', '100', '300', 'Filled', 't', 'lbt:T1']]
  assert.deepEqual(filterOrderRows(broker, ['remark', 'symbol'], 'broker'), [['remark', 'symbol'], ['lbt:T1', '700.HK']])
  const shadow = [['id', 'symbol', 'side', 'quantity', 'price', 'status', 'time'], ['s1', '700.HK', 'buy', '1', '2', 'New', 't']]
  assert.deepEqual(filterOrderRows(shadow, ['status'], 'shadow'), [['status'], ['New']])
})

s.test('filterOrderRows: bad fields are errors, and unknown venues are not silently accepted', () => {
  assert.throws(() => filterOrderRows([['id']], 'id', 'paper'), /\[UNKNOWN_FIELD\] fields 必须是字符串数组/)
  assert.throws(() => filterOrderRows([['id']], ['clientRequestId'], 'paper'), (error) => {
    assert.match(error.message, /订单没有字段「clientRequestId」/)
    assert.match(error.message, /id、symbol/)
    return true
  })
  assert.equal(ORDER_FIELD_INDEX.paper.remark, undefined)
})

s.test('filterQuoteRows: maps caller-facing quote keys onto the rendered columns', () => {
  const rows = [
    ['代码', '现价', '昨收', '涨跌', '开', '高', '低', '成交量'],
    ['AAPL.US', '110', '100', '10%', '101', '111', '99', '1000'],
  ]
  assert.deepEqual(filterQuoteRows(rows, ['symbol', 'lastDone', 'changePct']), [
    ['代码', '现价', '涨跌'],
    ['AAPL.US', '110', '10%'],
  ])
  assert.deepEqual(filterQuoteRows(rows, ['lastDone', 'lastDone', ' volume ']), [
    ['现价', '成交量'],
    ['110', '1000'],
  ])
  assert.equal(QUOTE_FIELD_INDEX.lastDone, 1)
})

s.test('filterQuoteRows: bad fields error with the available quote keys', () => {
  assert.throws(() => filterQuoteRows([[]], 'symbol'), /fields 必须是字符串数组/)
  assert.throws(() => filterQuoteRows([[]], ['bidPrice']), (error) => {
    assert.match(error.message, /行情没有字段「bidPrice」/)
    assert.match(error.message, /symbol、lastDone/)
    return true
  })
})

await s.run()
