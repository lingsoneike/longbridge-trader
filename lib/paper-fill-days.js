// Supplemental evidence for local resting orders. The ledger remains the source
// of truth. Never infer a missing opening balance from a later partial fill.
const shanghaiDay = at => Math.floor((at + 28_800_000) / 86_400_000)
const plan = id => id === null || (typeof id === 'string' && Boolean(id.trim()))
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a-b) < 1e-6
const shares = n => Number.isFinite(n) && n > 0 && n <= Number.MAX_SAFE_INTEGER && Math.abs(Math.round(n * 1e6) / 1e6 - n) < 1e-9

export function appendFillDay(order, { stamp, prevFilled, remaining, quantity, notional, fee, realized, owner, submitter }) {
  if (order.book !== 'paper') return
  if (!prevFilled && remaining > 0) order.fillDays = { submitter:submitter ?? null, rows:[] }
  // Single executions and legacy orders already partially filled stay unchanged.
  const days = order.fillDays
  if (!Array.isArray(days?.rows) || days.invalid) return
  const at = stamp.getTime(), prior = days.rows.at(-1)
  if (prevFilled && (!prior || !Number.isSafeInteger(prior.last) || prior.last > at ||
      typeof order.partialAt !== 'string' || Date.parse(order.partialAt) !== prior.last)) {
    days.invalid = true
    return
  }
  // Coalesce consecutive fills on the same day for the same P&L owner. A
  // polling loop cannot grow the ledger by one record per price update.
  const key = owner ?? null
  if (prior && prior.owner === key && shanghaiDay(prior.last) === shanghaiDay(at)) {
    if (![prior.quantity,prior.notional,prior.fees,prior.realized].every(Number.isFinite)) {
      days.invalid = true
      return
    }
    prior.last = at
    prior.quantity += quantity
    prior.notional += notional
    prior.fees += fee.total
    prior.realized += realized
  } else {
    days.rows.push({ first:at, last:at, owner:key, quantity, notional, fees:fee.total, realized })
  }
}

// Match the share unit used by PaperLedger.applySplit. Never rescale money or
// distribute a rounding residual to an arbitrary day.
export function rescaleFillDays(order, factor) {
  const days = order.fillDays
  if (!Array.isArray(days?.rows) || days.invalid) return
  for (const row of days.rows) {
    if (!shares(row?.quantity)) {
      days.invalid = true
      return
    }
    row.quantity = Math.round(row.quantity * factor * 1e6) / 1e6
  }
}

function totals() {
  return { quantity:0, notional:0, fees:0, realized:0, owners:new Map() }
}
function add(total, row) {
  total.quantity += row.quantity
  total.notional += row.notional
  total.fees += row.fees
  total.realized += row.realized
  if (row.owner !== null) total.owners.set(row.owner,(total.owners.get(row.owner) ?? 0) + row.realized)
}

// Start at Shanghai midnight, end inclusively at the report cutoff. Validate
// the WHOLE order even when no fills belong to the requested completed period.
export function periodFill(order, created, last, start, end) {
  const days = order.fillDays
  if (!Array.isArray(days?.rows) || !days.rows.length || days.invalid || !plan(days.submitter) ||
      !Number.isFinite(created) || order.partialAt == null) return null
  const all = totals(), selected = totals()
  let prev = created, pipeline = days.submitter, selectedLast = null
  for (const row of days.rows) {
    if (!Number.isSafeInteger(row?.first) || !Number.isSafeInteger(row.last) || row.first < prev ||
        row.last < row.first || shanghaiDay(row.first) !== shanghaiDay(row.last) ||
        !shares(row.quantity) || !Number.isFinite(row.notional) || row.notional <= 0 ||
        !Number.isFinite(row.fees) || row.fees < 0 || !Number.isFinite(row.realized) || !plan(row.owner)) return null
    // A resting short cover is re-keyed to its position owner by sweep().
    if (order.side === 'Buy' && row.owner !== null) pipeline = row.owner
    prev = row.last
    add(all,row)
    if (row.first >= start && row.last <= end) {
      add(selected,row)
      selectedLast = row.last
    }
  }
  const realized = order.realizedPnl === undefined && order.effect === 'Buy' ? 0 : order.realizedPnl
  const partial = typeof order.partialAt === 'string' && /Z$/.test(order.partialAt) ? Date.parse(order.partialAt) : NaN
  if (pipeline !== (order.pipeline ?? null) || !days.rows.some(r => r.first <= partial && partial <= r.last) ||
      (order.status === 'Filled' && days.rows.at(-1).first === last && partial < last && days.rows.at(-2)?.last !== partial) ||
      prev !== last || Math.abs(all.quantity - order.filledQuantity) >= 0.0000005 ||
      !near(all.notional,order.filledNotional) || !near(all.fees,order.feesTotal) || !near(all.realized,realized)) return null
  const split = order.realizedByPipeline ?? {}
  if (typeof split !== 'object' || Array.isArray(split) || Object.keys(split).length !== all.owners.size) return null
  for (const [id, value] of all.owners) if (!Object.hasOwn(split,id) || !near(value,split[id])) return null
  if (selectedLast === null) return { empty:true }
  return { last:selectedLast, order:{ ...order, pipeline:days.submitter, filledQuantity:Math.round(selected.quantity * 1e6) / 1e6, filledNotional:selected.notional,
    feesTotal:selected.fees, realizedPnl:selected.realized,
    realizedByPipeline:selected.owners.size ? Object.fromEntries(selected.owners) : null } }
}
