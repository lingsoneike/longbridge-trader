/** Buying power for one currency out of balance rows. `netAssets` is not
 *  spendable cash, so only buyPower counts; a row without a matching currency
 *  code is not evidence. Returns null when nothing usable is present. */
export function selectBuyingPower(rows, currency) {
  const want = String(currency || '').toUpperCase()
  for (const row of rows || []) {
    const code = String(row?.currency || '').toUpperCase()
    if (want && code && code !== want) continue
    const power = Number(row?.buyPower)
    if (Number.isFinite(power)) return power
  }
  return null
}

/** Exit-able quantity for one symbol: frozen shares can still be held but cannot
 *  be sold today, so when the broker reports availableQuantity the smaller of
 *  (held, available) counts. Without an availability field, held is the answer. */
export function sumHeldQuantity(rows, symbol, {
  quantityOf = (row) => row?.quantity,
  availableOf = (row) => row?.availableQuantity,
} = {}) {
  const want = String(symbol || '').trim().toUpperCase()
  if (!want) return null
  let total = 0
  for (const row of rows || []) {
    if (String(row?.symbol || '').trim().toUpperCase() !== want) continue
    const held = Number(quantityOf(row)) || 0
    const available = Number(availableOf(row))
    total += Number.isFinite(available) && available >= 0 ? Math.min(Math.max(held, 0), available) : held
  }
  return total
}

/** Flatten the OpenAPI position shape: stockPositions() returns channels, each
 *  with its own positions array. Missing/odd shapes are treated as empty. */
export function channelPositions(response) {
  const channels = response?.channels
  if (!Array.isArray(channels)) return []
  return channels.flatMap((channel) => (Array.isArray(channel?.positions) ? channel.positions : []))
}

/** How many symbols the account actually holds. A negative quantity is a short,
 *  still an open position; a flat book is a valid `0`, not a failed read. */
export function countOpenHoldings(rows, { quantityOf = (row) => row?.quantity } = {}) {
  if (!Array.isArray(rows)) return 0
  return rows.filter((row) => Math.abs(Number(quantityOf(row) ?? 0)) > 0).length
}
