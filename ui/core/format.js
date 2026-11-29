// format — core/format
define('core/format', [], () => {
  function parseSymbols(text) {
    return String(text || '')
      .split(/[\s,，;；、]+/)
      .map((item) => item.trim().toUpperCase())
      .filter(Boolean)
  }

  // ---- small helpers ----------------------------------------------------

  function money(currency, value) {
    if (!Number.isFinite(value)) return '—'
    const digits = Math.abs(value) >= 1000 ? 0 : 2
    return `${currency || ''} ${value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
  }

  function num(value, digits = 2) {
    if (!Number.isFinite(value)) return '—'
    return value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  }

  function percent(value, signed = true) {
    if (!Number.isFinite(value)) return '—'
    const sign = value > 0 ? (signed ? '+' : '') : value < 0 ? '−' : ''
    return `${sign}${(Math.abs(value) * 100).toFixed(1)}%`
  }

  // Level, not a delta: no leading sign. Whole percentages stay short ("45%").
  function pct(value) {
    if (!Number.isFinite(value)) return '—'
    const sign = value < 0 ? '−' : ''
    const text = (Math.abs(value) * 100).toFixed(1).replace(/\.0$/, '')
    return `${sign}${text}%`
  }

  // Limits are ratios; older configs sometimes store them as whole percentages.
  function driftRatio(value) {
    const raw = Number(value)
    if (!Number.isFinite(raw)) return NaN
    return Math.abs(raw) > 1 ? raw / 100 : raw
  }

  function dailyQuota(limits) {
    const base = limits || {}
    const source = base.dailyByCurrency
    let rows = []
    if (source && typeof source === 'object') {
      rows = Object.keys(source).map((currency) => {
        const item = source[currency] || {}
        return {
          currency,
          count: Number(item.count) || 0,
          limit: Number(item.limit) || 0,
          notional: Number(item.notional) || 0,
          notionalLimit: Number(item.notionalLimit) || 0,
        }
      })
    }
    if (!rows.length) {
      // Old snapshots only carry HKD. Keep the legacy bar working untouched.
      rows = [{
        currency: 'HKD',
        count: Number(base.dailyOrders) || 0,
        limit: Number(base.maxDailyOrders) || 0,
        notional: Number(base.dailyNotional) || 0,
        notionalLimit: Number(base.maxDailyNotional) || 0,
      }]
    }
    const active = rows.filter((row) => row.count > 0 || row.notional > 0)
    const bounded = rows.filter((row) => row.limit > 0 || row.notionalLimit > 0)
    const strict = bounded.slice().sort((a, b) => (a.limit || Infinity) - (b.limit || Infinity))[0] || rows[0]
    const count = rows.reduce((max, row) => Math.max(max, row.count), 0)
    const notional = rows.reduce((max, row) => Math.max(max, row.notional), 0)
    const ratio = rows.reduce((max, row) => {
      const byCount = row.limit > 0 ? row.count / row.limit : 0
      const byNotional = row.notionalLimit > 0 ? row.notional / row.notionalLimit : 0
      return Math.max(max, byCount, byNotional)
    }, 0)
    const full = rows.some((row) => (row.limit > 0 && row.count >= row.limit) || (row.notionalLimit > 0 && row.notional >= row.notionalLimit))
    return { rows, active, strict, count, limit: strict?.limit || 0, notional, notionalLimit: strict?.notionalLimit || 0, ratio, full, hot: ratio >= 0.8 }
  }

  function pnlTone(value) {
    if (!Number.isFinite(value) || value === 0) return ''
    // 中文习惯：涨红跌绿
    return value > 0 ? 'lbt-up' : 'lbt-down'
  }

  function timeText(iso) {
    if (!iso) return '—'
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return String(iso)
    const pad = (n) => String(n).padStart(2, '0')
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  }

  return { parseSymbols, money, num, percent, pct, driftRatio, dailyQuota, pnlTone, timeText }
})
