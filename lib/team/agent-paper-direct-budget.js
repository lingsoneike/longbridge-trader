export function prepareAgentPaperBudgetReservation(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_paper_budget (
    scope_day TEXT PRIMARY KEY, cents INTEGER NOT NULL, count INTEGER NOT NULL
  )`)
  const statement = db.prepare(`INSERT INTO agent_paper_budget (scope_day, cents, count) VALUES (?, ?, 1)
    ON CONFLICT(scope_day) DO UPDATE SET cents = cents + excluded.cents, count = count + 1
    WHERE cents <= ? - excluded.cents AND count < ?`)
  return ({ key, cents, maxCents, maxCount }) => Number(statement.run(key, cents, maxCents, maxCount).changes) === 1
}

// The caller supplies the canonical HK trading day and a server-derived
// scope key. Consume synchronously at the actual dispatch boundary.
export function createAgentPaperDirectBudget({ reserve } = {}) {
  return {
    consume({ scope, day, quantity, price, caps } = {}) {
      if (typeof scope !== 'string' || !scope || !/^\d{4}-\d{2}-\d{2}$/.test(day || '') ||
          !Number.isSafeInteger(quantity) || quantity < 1 || !Number.isFinite(price) || price <= 0) return false
      const cents = Math.ceil(quantity * price * 100)
      const limits = [caps?.maxOrderNotional, caps?.maxDailyNotional, caps?.maxNotional].map(x =>
        typeof x === 'number' && x > 0 ? Math.floor(x * 100) : NaN)
      if (!Number.isSafeInteger(cents) || !limits.every(Number.isSafeInteger) ||
          !Number.isSafeInteger(caps?.maxDailyOrders) || caps.maxDailyOrders < 1) return false
      const key = JSON.stringify([scope, day])
      if (cents > limits[0] || cents > Math.min(limits[1], limits[2])) return false
      try {
        return reserve?.({ key, cents, maxCents: Math.min(limits[1], limits[2]), maxCount: caps.maxDailyOrders }) === true
      } catch { return false }
    },
  }
}
