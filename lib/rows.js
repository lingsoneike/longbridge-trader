// Table row shaping for the read tools.
//
// Positions, orders and quotes are all rendered as positional tables, and their
// `fields` argument must trim columns without a second formatter. Keeping the
// column maps and the trim logic together makes each table's contract testable
// in isolation: unknown fields are errors, never silently empty columns.
import { money, pct, price, qty, signed, table } from './format.js'

// Column-per-field so a position row can be trimmed without inventing a second
// formatter. `fields` must name keys of this table; an unknown name is an
// error, not a silently empty column (T2.3).
export const POSITION_COLUMNS = [
  { key: 'symbol', label: '代码', cell: (p) => p.symbol },
  { key: 'symbolName', label: '名称', cell: (p) => p.symbolName || p.symbol },
  { key: 'side', label: '方向', cell: (p) => (p.side === 'short' || Number(p.quantity) < 0 ? '空' : '多') },
  { key: 'quantity', label: '数量', cell: (p) => qty(Math.abs(Number(p.quantity))) },
  { key: 'avgCost', label: '成本', cell: (p) => price(p.avgCost ?? p.costPrice) },
  { key: 'lastPrice', label: '现价', cell: (p) => price(p.lastPrice) },
  { key: 'marketValue', label: '市值', cell: (p) => (Number.isFinite(p.marketValue) ? money(p.marketValue, p.currency) : '—') },
  {
    key: 'unrealizedPnl',
    label: '浮动盈亏',
    cell: (p) =>
      Number.isFinite(p.unrealizedPnl) ? `${signed(p.unrealizedPnl, p.currency)} ${pct(p.unrealizedPct)}` : '—',
  },
]

/** Validate a `fields` argument against one table's column keys. */
export function pickColumns(columns, fields, kind) {
  if (fields === undefined || fields === null) return columns
  if (!Array.isArray(fields)) throw new Error('[UNKNOWN_FIELD] fields 必须是字符串数组。')
  const known = columns.map((column) => column.key)
  const wanted = []
  for (const raw of fields) {
    const key = String(raw || '').trim()
    if (!key) continue
    if (!known.includes(key)) {
      throw new Error(`[UNKNOWN_FIELD] ${kind}没有字段「${key}」；可用：${known.join('、')}。`)
    }
    if (!wanted.includes(key)) wanted.push(key)
  }
  if (!wanted.length) return columns
  return wanted.map((key) => columns.find((column) => column.key === key))
}

export function positionsTable(rows, fields = null) {
  if (!rows.length) return '（空仓）'
  const columns = pickColumns(POSITION_COLUMNS, fields, '持仓')
  return table([columns.map((column) => column.label), ...rows.map((p) => columns.map((column) => column.cell(p)))])
}

// Order tables are built per venue with different columns; the field maps let
// `fields` trim them without another formatter. Keys are the names callers see
// in the schema, indexes point into that venue's header row.
export const ORDER_FIELD_INDEX = {
  paper: { id: 0, symbol: 1, side: 2, quantity: 3, price: 4, book: 5, status: 6, time: 7 },
  broker: { id: 0, symbol: 1, side: 2, quantity: 3, price: 4, status: 5, time: 6, remark: 7 },
  shadow: { id: 0, symbol: 1, side: 2, quantity: 3, price: 4, status: 5, time: 6 },
  unknown: { id: 0, symbol: 1, side: 2, quantity: 3, price: 4, status: 5, time: 6, remark: 7 },
}

export function filterOrderRows(rows, fields, venue) {
  if (fields === undefined || fields === null) return rows
  if (!Array.isArray(fields)) throw new Error('[UNKNOWN_FIELD] fields 必须是字符串数组。')
  const map = ORDER_FIELD_INDEX[venue]
  const wanted = []
  for (const raw of fields) {
    const key = String(raw || '').trim()
    if (!key) continue
    if (!Object.prototype.hasOwnProperty.call(map, key)) {
      throw new Error(`[UNKNOWN_FIELD] 订单没有字段「${key}」；可用：${Object.keys(map).join('、')}。`)
    }
    if (!wanted.includes(key)) wanted.push(key)
  }
  if (!wanted.length) return rows
  const indexes = wanted.map((key) => map[key])
  return [indexes.map((index) => rows[0][index]), ...rows.slice(1).map((row) => indexes.map((index) => row[index]))]
}

// Quote rows are positional too; `fields` maps the names a caller would guess
// (lastDone, changePct) onto the columns the table already renders.
export const QUOTE_FIELD_INDEX = {
  symbol: 0,
  lastDone: 1,
  prevClose: 2,
  changePct: 3,
  open: 4,
  high: 5,
  low: 6,
  volume: 7,
}

export function filterQuoteRows(rows, fields) {
  if (fields === undefined || fields === null) return rows
  if (!Array.isArray(fields)) throw new Error('[UNKNOWN_FIELD] fields 必须是字符串数组。')
  const wanted = []
  for (const raw of fields) {
    const key = String(raw || '').trim()
    if (!key) continue
    if (!Object.prototype.hasOwnProperty.call(QUOTE_FIELD_INDEX, key)) {
      throw new Error(`[UNKNOWN_FIELD] 行情没有字段「${key}」；可用：${Object.keys(QUOTE_FIELD_INDEX).join('、')}。`)
    }
    if (!wanted.includes(key)) wanted.push(key)
  }
  if (!wanted.length) return rows
  const indexes = wanted.map((key) => QUOTE_FIELD_INDEX[key])
  return [indexes.map((index) => rows[0][index]), ...rows.slice(1).map((row) => indexes.map((index) => row[index]))]
}
