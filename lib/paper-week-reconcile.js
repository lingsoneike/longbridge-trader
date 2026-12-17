// Read-only cross-check of one completed Beijing natural week. Seven daily
// windows and the independent weekly window come from the same snapshot;
// this is a period/allocation audit, not a second data source.
import { paperWindowEvidence } from './paper-period-report.js'

const DAY = 86_400_000
const UTC8 = 8 * 3_600_000
const EPSILON = 1e-6
const AMOUNT_FIELDS = ['turnover', 'fees', 'realized']
const COUNT_FIELDS = ['fills', 'buys', 'sells']
const OUTPUT_FIELDS = ['fills', 'buys', 'sells', 'turnover', 'fees', 'realized']
const CURRENCIES = new Set(['HKD', 'USD', 'CNH'])
const planId = id => typeof id === 'string' && id.trim() ? id : null
const dateKey = ms => new Date(ms + UTC8).toISOString().slice(0, 10)
const localIso = ms => new Date(ms + UTC8).toISOString().slice(0, 19) + '+08:00'

export function weekBounds(now) {
  const ms = now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(ms) || !Number.isFinite(new Date(ms + UTC8).getTime())) throw new RangeError('核对需要有效的读取时间')
  const today = Math.floor((ms + UTC8) / DAY) * DAY - UTC8
  const monday = today - ((new Date(today + UTC8).getUTCDay() + 6) % 7) * DAY
  return { start: monday - 7 * DAY, end: monday }
}

export function collectPaperWeek(state, now) {
  const { start, end } = weekBounds(now)
  const ms = now instanceof Date ? now.getTime() : now
  const days = []
  for (let i = 0; i < 7; i++) {
    const dayStart = start + i * DAY
    const evidence = paperWindowEvidence(state, dayStart, ms, dayStart + DAY - 1)
    days.push({ date: dateKey(dayStart), report: evidence.report, orders: evidence.orders, reasons: evidence.reasons })
  }
  const week = paperWindowEvidence(state, start, ms, end - 1)
  return {
    start, end, days,
    week: { report: week.report, orders: week.orders, reasons: week.reasons },
  }
}

/** Pure comparison of already collected sides. Tests inject differences by
 * cloning one side instead of trusting another run of the same code. */
export function comparePaperWeek(days, week) {
  const reasons = new Set()
  const rejectCurrency = () => reasons.add('type-unknown')
  const plans = new Set()
  for (const side of [...days, week]) {
    for (const row of side?.report?.byCurrency ?? []) {
      if (!CURRENCIES.has(row?.currency)) rejectCurrency()
    }
    for (const row of side?.report?.byPipeline ?? []) {
      if (!CURRENCIES.has(row?.currency)) {
        rejectCurrency()
        continue
      }
      const id = planId(row?.pipeline)
      if (id != null) plans.add(id)
    }
    for (const order of side?.orders ?? []) {
      if (!CURRENCIES.has(order?.currency)) {
        rejectCurrency()
        continue
      }
      const id = planId(order?.pipeline)
      if (id != null) plans.add(id)
    }
  }
  const codes = new Map([...plans].sort().map((id, index) => [id, `P${index + 1}`]))
  const codeOf = id => {
    const raw = planId(id)
    return raw == null ? null : codes.get(raw) ?? null
  }

  for (const side of [...days, week]) {
    for (const reason of side?.reasons ?? []) reasons.add(reason)
  }
  const taint = new Map()
  const markTaint = (scopeKey, windowId, field) => {
    const key = `${scopeKey}|${windowId}`
    if (field === '*') {
      taint.set(key, '*')
      return
    }
    const current = taint.get(key)
    if (current === '*') return
    if (current) current.add(field)
    else taint.set(key, new Set([field]))
  }
  const tainted = (scopeKey, windowId, field) => {
    const entry = taint.get(`${scopeKey}|${windowId}`)
    return entry === '*' || Boolean(entry && entry.has(field))
  }
  const anyTainted = (scopeKey, field, windows) => windows.some(window => tainted(scopeKey, window.id, field))
  const anyAllTainted = (scopeKey, windows) => windows.some(window => taint.get(`${scopeKey}|${window.id}`) === '*')

  const identitiesOf = side => {
    const identities = []
    for (const order of side?.orders ?? []) {
      if (!CURRENCIES.has(order?.currency)) {
        rejectCurrency()
        continue
      }
      identities.push({
        rawKey: JSON.stringify([String(order?.id ?? ''), String(order?.currency ?? ''), String(order?.side ?? ''), planId(order?.pipeline)]),
        currency: order.currency,
        side: order?.side,
        pipeline: planId(order?.pipeline),
      })
    }
    return identities
  }

  const validateWindow = (side, id) => {
    const currencyRows = new Map()
    const pipelineRows = new Map()
    const scopeRows = new Map()
    const checkRow = (scopeKey, row) => {
      for (const field of COUNT_FIELDS) {
        if (!Number.isSafeInteger(row[field]) || row[field] < 0) {
          reasons.add('invalid-count')
          markTaint(scopeKey, id, field)
        }
      }
      for (const field of AMOUNT_FIELDS) {
        if (!Number.isFinite(row[field])) {
          reasons.add('amount-missing')
          markTaint(scopeKey, id, field)
        }
      }
    }
    for (const row of side?.report?.byCurrency ?? []) {
      if (!CURRENCIES.has(row?.currency)) {
        rejectCurrency()
        continue
      }
      const scopeKey = `c|${row.currency}`
      if (currencyRows.has(row.currency)) {
        reasons.add('duplicate-group')
        markTaint(scopeKey, id, '*')
        continue
      }
      currencyRows.set(row.currency, row)
      scopeRows.set(scopeKey, row)
      checkRow(scopeKey, row)
    }
    for (const row of side?.report?.byPipeline ?? []) {
      if (!CURRENCIES.has(row?.currency)) {
        rejectCurrency()
        continue
      }
      const key = JSON.stringify([row.currency, planId(row.pipeline)])
      const scopeKey = `p|${key}`
      if (pipelineRows.has(key)) {
        reasons.add('duplicate-group')
        markTaint(scopeKey, id, '*')
        continue
      }
      pipelineRows.set(key, row)
      scopeRows.set(scopeKey, row)
      checkRow(scopeKey, row)
    }
    const identities = new Map(identitiesOf(side).map(identity => [identity.rawKey, identity]))
    for (const identity of identities.values()) {
      const currencyKey = `c|${identity.currency}`
      if (!currencyRows.has(identity.currency)) {
        reasons.add('missing-group')
        markTaint(currencyKey, id, '*')
      }
      const pipelineKey = JSON.stringify([identity.currency, identity.pipeline])
      if (!pipelineRows.has(pipelineKey)) {
        reasons.add('missing-group')
        markTaint(`p|${pipelineKey}`, id, '*')
      }
    }
    return { id, currencyRows, pipelineRows, scopeRows, identities }
  }
  const windows = [
    ...days.map((day, index) => validateWindow(day, day?.date ?? `day-${index}`)),
    validateWindow(week, 'week'),
  ]
  const dayWindows = windows.slice(0, days.length)
  const weekWindow = windows[days.length]

  const dayByIdentity = new Map()
  for (const day of days) for (const identity of identitiesOf(day)) if (!dayByIdentity.has(identity.rawKey)) dayByIdentity.set(identity.rawKey, identity)
  const weekByIdentity = new Map(identitiesOf(week).map(identity => [identity.rawKey, identity]))

  const currencyKeys = new Set()
  for (const window of windows) for (const key of window.currencyRows.keys()) currencyKeys.add(key)
  for (const identity of [...dayByIdentity.values(), ...weekByIdentity.values()]) currencyKeys.add(identity.currency)
  const pipelineKeys = new Set()
  for (const window of windows) for (const key of window.pipelineRows.keys()) pipelineKeys.add(key)
  for (const identity of [...dayByIdentity.values(), ...weekByIdentity.values()]) {
    pipelineKeys.add(JSON.stringify([identity.currency, identity.pipeline]))
  }

  const planRank = key => {
    const [currency, pipeline] = JSON.parse(key)
    const code = pipeline == null ? null : codes.get(pipeline)
    return [currency, code == null ? Infinity : Number(code.slice(1))]
  }
  const sortedCurrencyKeys = [...currencyKeys].sort()
  const sortedPipelineKeys = [...pipelineKeys].sort((a, b) => {
    const [ca, pa] = planRank(a), [cb, pb] = planRank(b)
    if (ca !== cb) return ca < cb ? -1 : 1
    return pa - pb
  })

  const counts = set => {
    let buys = 0, sells = 0
    for (const identity of set.values()) {
      if (identity.side === 'Buy') buys++
      else if (identity.side === 'Sell') sells++
    }
    return { fills: set.size, buys, sells }
  }

  const differences = []
  const compareScope = (base, scopeKey, dayRows, weekRow, daySet, weekSet, rowOfWindow, verifiedOfWindow) => {
    const dayPresent = dayRows.length > 0 || daySet.size > 0
    const weekPresent = weekRow != null || weekSet.size > 0
    for (const field of AMOUNT_FIELDS) {
      if (anyTainted(scopeKey, field, windows)) continue
      let day = null
      if (dayPresent && dayRows.length) {
        let total = 0, ok = true
        for (const row of dayRows) {
          const value = row?.[field]
          if (!Number.isFinite(value) || !Number.isFinite(total + value)) { ok = false; break }
          total += value
        }
        day = ok ? total : null
      }
      const weekValue = weekPresent && weekRow && Number.isFinite(weekRow[field]) ? weekRow[field] : null
      // Missing or unknown fields are incompleteness evidence, not a
      // confirmed difference between two present subtotals. A key only on
      // one side still reports the other side as null, never zero.
      if (dayPresent !== weekPresent) {
        differences.push({ ...base, field, day, week: weekValue })
      } else if (day !== null && weekValue !== null && Math.abs(day - weekValue) >= EPSILON) {
        differences.push({ ...base, field, day, week: weekValue })
      }
    }
    if (!anyAllTainted(scopeKey, windows)) {
      const dayCounts = dayPresent ? counts(daySet) : null
      const weekCounts = weekPresent ? counts(weekSet) : null
      for (const field of COUNT_FIELDS) {
        const day = dayCounts ? dayCounts[field] : null
        const weekValue = weekCounts ? weekCounts[field] : null
        if (day !== weekValue) differences.push({ ...base, field, day, week: weekValue })
      }
      let missing = 0, extra = 0
      for (const key of weekSet.keys()) if (!daySet.has(key)) missing++
      for (const key of daySet.keys()) if (!weekSet.has(key)) extra++
      if (missing || extra) differences.push({ ...base, field: 'identities', missing, extra })
    }
    for (const window of windows) {
      const row = rowOfWindow(window)
      if (!row) continue
      const verified = verifiedOfWindow(window)
      for (const field of COUNT_FIELDS) {
        if (tainted(scopeKey, window.id, field)) continue
        if (row[field] !== verified[field]) {
          differences.push({ ...base, window: window.id, field, reported: row[field], verified: verified[field] })
        }
      }
    }
  }

  for (const currency of sortedCurrencyKeys) {
    const scopeKey = `c|${currency}`
    const dayRows = dayWindows.map(window => window.currencyRows.get(currency)).filter(Boolean)
    const daySet = new Map([...dayByIdentity].filter(([, identity]) => identity.currency === currency))
    const weekSet = new Map([...weekByIdentity].filter(([, identity]) => identity.currency === currency))
    compareScope(
      { scope: 'currency', currency },
      scopeKey,
      dayRows,
      weekWindow.currencyRows.get(currency),
      daySet,
      weekSet,
      window => window.currencyRows.get(currency),
      window => counts(new Map([...window.identities].filter(([, identity]) => identity.currency === currency))),
    )
  }
  for (const key of sortedPipelineKeys) {
    const [currency, pipeline] = JSON.parse(key)
    const scopeKey = `p|${key}`
    const dayRows = dayWindows.map(window => window.pipelineRows.get(key)).filter(Boolean)
    const daySet = new Map([...dayByIdentity].filter(([, identity]) => identity.currency === currency && identity.pipeline === pipeline))
    const weekSet = new Map([...weekByIdentity].filter(([, identity]) => identity.currency === currency && identity.pipeline === pipeline))
    compareScope(
      { scope: 'pipeline', currency, pipeline: codeOf(pipeline) },
      scopeKey,
      dayRows,
      weekWindow.pipelineRows.get(key),
      daySet,
      weekSet,
      window => window.pipelineRows.get(key),
      window => counts(new Map([...window.identities].filter(([, identity]) => identity.currency === currency && identity.pipeline === pipeline))),
    )
  }

  const formatRow = row => {
    const out = { currency: row.currency }
    if (Object.hasOwn(row, 'pipeline')) out.pipeline = codeOf(row.pipeline)
    for (const field of OUTPUT_FIELDS) out[field] = Number.isFinite(row[field]) ? row[field] : null
    return out
  }
  const sortRows = rows => rows.slice().sort((a, b) => {
    if (a.currency !== b.currency) return a.currency < b.currency ? -1 : 1
    const aHas = Object.hasOwn(a, 'pipeline'), bHas = Object.hasOwn(b, 'pipeline')
    if (!aHas || !bHas || a.pipeline === b.pipeline) return 0
    if (a.pipeline === null) return 1
    if (b.pipeline === null) return -1
    return Number(a.pipeline.slice(1)) - Number(b.pipeline.slice(1))
  })
  const formatSide = side => ({
    byCurrency: sortRows((side?.report?.byCurrency ?? [])
      .filter(row => row && CURRENCIES.has(row.currency)).map(formatRow)),
    byPipeline: sortRows((side?.report?.byPipeline ?? [])
      .filter(row => row && CURRENCIES.has(row.currency)).map(formatRow)),
  })

  return {
    days: days.map(day => ({ date: day?.date ?? null, ...formatSide(day) })),
    week: formatSide(week),
    differences,
    reasons: [...reasons].sort(),
    status: reasons.size ? 'incomplete' : differences.length ? 'different' : 'matched',
  }
}

/** Ledger half of `scripts/reconcile-paper-week.mjs`. `paper` is a validated
 * snapshot placeholder `{ state }`; the script adds the watch evidence and
 * the Chinese summary. Only fixed reason codes and whitelisted fields leave. */
export function reconcilePaperWeek(paper, { now, ledgerSha256 = null } = {}) {
  const { start, end } = weekBounds(now)
  const ms = now instanceof Date ? now.getTime() : now
  const header = {
    mode: 'paper', timeZone: 'Asia/Shanghai', start: localIso(start),
    until: localIso(end), asOf: new Date(ms).toISOString(),
    ledgerSha256: typeof ledgerSha256 === 'string' ? ledgerSha256 : null,
  }
  if (!paper || paper.loadProblem || paper.recovered || !Array.isArray(paper.state?.orders)) {
    return {
      ...header,
      ledger: {
        status: 'incomplete',
        days: Array.from({ length: 7 }, (_, i) => ({ date: dateKey(start + i * DAY), byCurrency: [], byPipeline: [] })),
        week: { byCurrency: [], byPipeline: [] },
        differences: [],
        reasons: ['ledger-unavailable'],
      },
    }
  }
  const sides = collectPaperWeek(paper.state, ms)
  const compared = comparePaperWeek(sides.days, sides.week)
  const reasonList = compared.reasons
  const weekActivity = sides.week.orders.length > 0 || sides.week.report.byCurrency.length > 0
  let status
  if (reasonList.length) status = 'incomplete'
  else if (compared.differences.length) status = 'different'
  else if (!weekActivity) status = 'empty'
  else status = 'matched'
  return {
    ...header,
    ledger: {
      status,
      days: compared.days,
      week: compared.week,
      differences: compared.differences,
      reasons: reasonList,
    },
  }
}
