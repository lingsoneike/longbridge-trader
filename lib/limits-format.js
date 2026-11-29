// Daily-quota and limit formatting, kept out of the closure so the text is
// testable without a ledger.
import { money } from './format.js'

export function usageLine(usage) {
  const table = usage || {}
  return ['HKD', 'USD', 'CNH']
    .filter((currency) => (table[currency]?.count ?? 0) > 0)
    .map((currency) => `${currency} ${table[currency].count} 笔 / ${money(table[currency].notional)}`)
    .join('，') || '0 笔'
}

/** A limit is either one number for every currency or an object keyed by it. */
export function limitLine(value) {
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .filter(([, v]) => Number.isFinite(Number(v)) && Number(v) > 0)
      .map(([currency, v]) => `${currency} ${money(v)}`)
      .join(' / ') || '未设置'
  }
  return money(value)
}
