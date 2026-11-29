#!/usr/bin/env node
// Replay one paper trading day from a candle file (T6.4).
//
// The point is a byte-stable baseline: the same candles and the same rule must
// print the same fills and balance on every run. Wall-clock time never enters
// the ledger — every order carries the candle's own timestamp.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PaperLedger } from '../lib/paper.js'

export function replayDay(day) {
  const { symbol, quantity, candles } = day
  if (!symbol || !Number.isInteger(quantity) || quantity <= 0 || !Array.isArray(candles) || candles.length < 2) {
    throw new Error('fixture needs {symbol, quantity, candles>=2}')
  }
  const dir = mkdtempSync(join(tmpdir(), 'lbt-replay-'))
  try {
    const book = new PaperLedger(join(dir, 'paper.json'), day.initialCash || { HKD: 1000000 })
    const quote = (candle) => ({
      lastDone: candle.lastDone,
      prevClose: candle.prevClose ?? candle.lastDone,
      volume: candle.volume,
    })

    const fills = []
    for (const step of [
      { side: 'Buy', candle: candles[0] },
      { side: 'Sell', candle: candles[candles.length - 1] },
    ]) {
      const result = book.place({
        symbol,
        side: step.side,
        quantity,
        orderType: 'MO',
        pool: 'long',
        quote: quote(step.candle),
        now: new Date(step.candle.at),
        holidays: [],
      })
      if (!result.ok) throw new Error(`${step.side} failed: [${result.code}] ${result.message}`)
      fills.push({
        side: step.side,
        quantity: result.order.filledQuantity,
        price: result.order.avgFillPrice,
        commission: result.order.commission,
      })
    }

    const cash = Object.fromEntries(
      Object.entries(book.state.cash)
        .filter(([, value]) => Number(value) !== 0)
        .map(([currency, value]) => [currency, Math.round(value * 100) / 100]),
    )
    return {
      symbol,
      fills,
      cash,
      realized: Object.fromEntries(
        Object.entries(book.state.realized).map(([key, value]) => [key, Math.round(Number(value) * 100) / 100]),
      ),
      orders: book.state.orders.length,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const main = process.argv[1] ? pathToFileURL(process.argv[1]).href === import.meta.url : false
if (main) {
  const here = dirname(fileURLToPath(import.meta.url))
  const fixture = process.argv[2] || join(here, '..', 'test', 'fixtures', 'replay-day.json')
  try {
    const summary = replayDay(JSON.parse(readFileSync(fixture, 'utf8')))
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  } catch (error) {
    console.error(String(error?.message || error))
    process.exit(1)
  }
}
