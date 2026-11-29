// Fake Longbridge transport for the black-box suites.
//
// The plugin talks to the broker through two seams: `getContexts` (OpenAPI) and
// `runCli` (the longbridge CLI). Production installs neither; this module swaps
// in deterministic in-memory fakes so the live/broker-paper branches can be
// exercised offline. It is test-only and never imported by index.js.
import { setContextsProvider } from '../../lib/sdk.js'
import { setCliExec } from '../../lib/cli.js'

function b64url(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

/** A token whose payload says paper (`ac: lb_papertrading`) or live (`ac: lb`). */
export function fakeToken(kind = 'live') {
  const claims = kind === 'paper'
    ? { ac: 'lb_papertrading', ik: 'lb_papertrading_key' }
    : { ac: 'lb', ik: 'live_key' }
  return `eyJhbGciOiJSUzI1NiJ9.${b64url(claims)}.signature`
}

const QUOTES = {
  '700.HK': { symbol: '700.HK', lastDone: 412.4, prevClose: 405.0, open: 407.2, high: 415.0, low: 404.1, volume: 18_400_000, lotSize: 100 },
  '9988.HK': { symbol: '9988.HK', lastDone: 88.15, prevClose: 87.6, open: 87.9, high: 88.9, low: 87.2, volume: 22_000_000, lotSize: 100 },
  'AAPL.US': { symbol: 'AAPL.US', lastDone: 231.4, prevClose: 229.8, open: 230.1, high: 232.2, low: 229.4, volume: 51_000_000, lotSize: 1 },
}

/**
 * Install a fake broker. Returns the mutable state plus `restore()`.
 *
 * Trade methods return the shapes the real SDK documents: submitOrder answers
 * `{ orderId }`, orderDetail/ todayOrders answer order records, stockPositions
 * answers `{ channels: [{ positions }] }`, accountBalance answers an array.
 */
export function installFakeBroker({ now = Date.now } = {}) {
  const state = {
    orders: [],
    positions: [{ symbol: '700.HK', quantity: '300', availableQuantity: '300', costPrice: '380', currency: 'HKD' }],
    balances: { HKD: { currency: 'HKD', totalCash: '500000', buyPower: '500000', netAssets: '600000' } },
    history: [],
    submitted: [],
    cancelled: [],
    failures: {}, // method -> Error thrown on next call
    nextOrderId: 1,
  }

  function takeFailure(method) {
    const error = state.failures[method]
    if (error) {
      delete state.failures[method]
      throw error
    }
  }

  function orderSeed(request) {
    const id = `ORD${String(state.nextOrderId++).padStart(4, '0')}`
    return {
      orderId: id,
      symbol: request?.symbol,
      side: request?.side === 2 ? 'Sell' : 'Buy',
      quantity: Number(request?.submittedQuantity?.toString?.() ?? request?.submittedQuantity ?? 0),
      price: Number(request?.submittedPrice?.toString?.() ?? request?.submittedPrice ?? 0),
      remark: request?.remark,
      clientRequestId: request?.clientRequestId,
      status: 5, // Filled
      executedQuantity: Number(request?.submittedQuantity?.toString?.() ?? 0),
      executedPrice: Number(request?.submittedPrice?.toString?.() ?? 0),
    }
  }

  const trade = {
    async submitOrder(request) {
      takeFailure('submitOrder')
      const order = orderSeed(request)
      state.orders.push(order)
      state.submitted.push(order)
      return { orderId: order.orderId }
    },
    async cancelOrder(orderId) {
      takeFailure('cancelOrder')
      state.cancelled.push(orderId)
      const order = state.orders.find((row) => row.orderId === orderId)
      if (order) order.status = 15 // Canceled
      return null
    },
    async orderDetail(orderId) {
      takeFailure('orderDetail')
      const order = state.orders.find((row) => row.orderId === orderId)
      return order ? { ...order } : { orderId, status: 7 }
    },
    async todayOrders() {
      takeFailure('todayOrders')
      return state.orders.map((row) => ({ ...row }))
    },
    async historyOrders() {
      takeFailure('historyOrders')
      return state.history.map((row) => ({ ...row }))
    },
    async stockPositions() {
      takeFailure('stockPositions')
      return { channels: [{ positions: state.positions.map((row) => ({ ...row })) }] }
    },
    async accountBalance(currency) {
      takeFailure('accountBalance')
      const rows = Object.values(state.balances)
      return currency ? rows.filter((row) => row.currency === currency) : rows
    },
  }

  const quote = {
    async quote(symbols) {
      takeFailure('quote')
      const wanted = (Array.isArray(symbols) ? symbols : [symbols]).map(String)
      return wanted.map((symbol) => {
        const base = QUOTES[symbol] || { symbol, lastDone: 100, prevClose: 100, open: 100, high: 100, low: 100, volume: 1_000_000, lotSize: 100 }
        return { ...base, timestamp: new Date(now()) }
      })
    },
    async candlesticks() {
      takeFailure('candlesticks')
      return []
    },
  }

  const contexts = { trade, quote, sdk: {}, key: 'fake' }
  setContextsProvider(() => contexts)

  // CLI branches: answer by command family with the same JSON the CLI prints.
  setCliExec((bin, argv) => {
    const command = argv[0]
    const sub = argv[1]
    if (command === 'quote') {
      // The CLI prints snake_case fields; `last` is what normaliseQuoteRows reads.
      return JSON.stringify(Object.values(QUOTES).map((q) => ({
        symbol: q.symbol,
        last: String(q.lastDone),
        prev_close: String(q.prevClose),
        open: String(q.open),
        high: String(q.high),
        low: String(q.low),
        volume: String(q.volume),
        lot_size: q.lotSize,
      })))
    }
    if (command === 'positions') {
      // The real CLI prints snake_case rows; the adapter normalises them.
      return JSON.stringify(
        state.positions.map((row) => ({
          symbol: row.symbol,
          quantity: row.quantity,
          available: row.availableQuantity,
          cost_price: row.costPrice,
          currency: row.currency,
        })),
      )
    }
    if (command === 'assets') {
      return JSON.stringify(Object.values(state.balances))
    }
    if (command === 'order' && sub === 'list') {
      return JSON.stringify(state.orders)
    }
    if (command === 'order' && sub === 'preview') {
      return JSON.stringify({ orderId: 'PREVIEW1' })
    }
    if (command === 'order' && (sub === 'execute' || sub === 'confirm')) {
      return JSON.stringify({ orderId: `ORD${String(state.nextOrderId++).padStart(4, '0')}` })
    }
    if (command === 'order' && sub === 'cancel') {
      return JSON.stringify({ ok: true })
    }
    if (command === 'kline') {
      // Sixty deterministic daily candles: enough for the ma/rsi/breakout rules.
      const rows = Array.from({ length: 60 }, (_, i) => {
        const close = 400 + Math.sin(i / 4) * 12 + i * 0.4
        return {
          time: new Date(Date.UTC(2026, 8, 1 + i, 6)).toISOString(),
          open: close - 1.2,
          high: close + 2.1,
          low: close - 2.4,
          close,
          volume: 10_000_000 + i * 10_000,
        }
      })
      return JSON.stringify(rows)
    }
    if (command === 'check' || command === 'status') {
      return JSON.stringify({ ok: true })
    }
    return JSON.stringify({})
  })

  return {
    state,
    contexts,
    restore() {
      setContextsProvider(null)
      setCliExec(null)
    },
  }
}
