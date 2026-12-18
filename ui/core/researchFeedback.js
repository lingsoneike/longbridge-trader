// Pure, read-only projection for research feedback. No clock, network or DOM.
define('core/researchFeedback', [], () => {
  const CATEGORY_KEYS = ['noTrade', 'insufficientData', 'unclassified', 'failed', 'stopped', 'timeout']
  const COUNT_KEYS = ['total', ...CATEGORY_KEYS]
  const WEEK_KEYS = ['monday', 'current', ...COUNT_KEYS]
  const WEEKS_KEYS = ['weeks', 'prior', 'undated']
  const SUMMARY_KEYS = ['total', ...CATEGORY_KEYS, 'unknown', 'awaiting', 'more']
  const MONDAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
  const WEEK_MS = 604800000
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key)

  function isPlainRecord(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
    const proto = Object.getPrototypeOf(value)
    return proto === Object.prototype || proto === null
  }

  function hasExactKeys(value, keys) {
    if (!isPlainRecord(value)) return false
    const names = Object.keys(value)
    return names.length === keys.length && keys.every(key => own(value, key))
  }

  function isCount(value) {
    return Number.isSafeInteger(value) && value >= 0
  }

  function readCounts(value, exact) {
    if (!isPlainRecord(value)) return null
    if (exact && !hasExactKeys(value, COUNT_KEYS)) return null
    const out = {}
    for (const key of COUNT_KEYS) {
      if (!own(value, key) || !isCount(value[key])) return null
      out[key] = value[key]
    }
    let sum = 0
    for (const key of CATEGORY_KEYS) sum += out[key]
    return sum === out.total ? out : null
  }

  // Keep the established summary contract: extra fields are ignored, never copied.
  // Missing or malformed weekly data is handled separately and never invalidates this part.
  function summarizeFeedback(data) {
    if (!isPlainRecord(data)) return null
    for (const key of SUMMARY_KEYS) {
      if (!own(data, key)) return null
      if (key === 'more' ? typeof data[key] !== 'boolean' : !isCount(data[key])) return null
    }
    const total = data.total
    if (total <= 0 || total > 100) return null
    let sum = data.unknown + data.awaiting
    for (const key of CATEGORY_KEYS) sum += data[key]
    if (sum !== total) return null
    if (data.more && total !== 100) return null
    const out = {}
    for (const key of SUMMARY_KEYS) out[key] = data[key]
    return out
  }

  // Strict YYYY-MM-DD, a real calendar date, and a Monday. Uses explicit UTC fields only.
  function mondayMs(text) {
    if (typeof text !== 'string') return null
    const match = MONDAY_PATTERN.exec(text)
    if (!match) return null
    const year = Number(match[1])
    const month = Number(match[2])
    const day = Number(match[3])
    if (month < 1 || month > 12 || day < 1 || day > 31) return null
    const date = new Date(0)
    date.setUTCHours(0, 0, 0, 0)
    date.setUTCFullYear(year, month - 1, day)
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
    if (date.getUTCDay() !== 1) return null
    const ms = date.getTime()
    return Number.isFinite(ms) ? ms : null
  }

  function displayGroup(counts) {
    return {
      total: counts.total,
      items: CATEGORY_KEYS.filter(key => counts[key] > 0).map(key => ({ key, count: counts[key] })),
    }
  }

  // undefined means an older server omitted feedbackWeeks: keep the legacy summary only.
  // Anything present must be complete and self-consistent; malformed input yields no weekly numbers.
  function projectFeedbackWeeks(summary, weeks) {
    if (weeks === undefined) return { state: 'legacy' }
    if (!isPlainRecord(summary)) return { state: 'invalid' }
    for (const key of CATEGORY_KEYS) if (!isCount(summary[key])) return { state: 'invalid' }
    if (!hasExactKeys(weeks, WEEKS_KEYS) || !Array.isArray(weeks.weeks) || weeks.weeks.length !== 8) return { state: 'invalid' }
    const prior = readCounts(weeks.prior, true)
    const undated = readCounts(weeks.undated, true)
    if (!prior || !undated) return { state: 'invalid' }
    const rows = []
    let previous = null
    for (let index = 0; index < 8; index++) {
      const row = weeks.weeks[index]
      if (!hasExactKeys(row, WEEK_KEYS)) return { state: 'invalid' }
      const ms = mondayMs(row.monday)
      if (ms === null) return { state: 'invalid' }
      if (previous !== null && ms - previous !== WEEK_MS) return { state: 'invalid' }
      if (typeof row.current !== 'boolean' || row.current !== (index === 7)) return { state: 'invalid' }
      const counts = readCounts(row, false)
      if (!counts) return { state: 'invalid' }
      rows.push({ monday: row.monday, current: row.current, ...counts })
      previous = ms
    }
    // Per-category conservation: equal aggregate totals cannot excuse swapped categories.
    for (const key of CATEGORY_KEYS) {
      let sum = prior[key] + undated[key]
      for (const row of rows) sum += row[key]
      if (sum !== summary[key]) return { state: 'invalid' }
    }
    const newestFirst = rows.slice().reverse().map(row => ({
      monday: row.monday,
      current: row.current,
      total: row.total,
      items: displayGroup(row).items,
    }))
    return {
      state: 'valid',
      rows: newestFirst,
      prior: displayGroup(prior),
      undated: displayGroup(undated),
      allEmpty: rows.every(row => row.total === 0) && prior.total === 0 && undated.total === 0,
    }
  }

  function researchFeedbackView(feedback, weeks) {
    if (feedback === undefined) return { state: 'missing', summary: null, weeks: null }
    if (feedback === null) return { state: 'empty', summary: null, weeks: null }
    const summary = summarizeFeedback(feedback)
    if (!summary) return { state: 'invalid', summary: null, weeks: null }
    const projection = projectFeedbackWeeks(summary, weeks)
    if (projection.state === 'legacy') return { state: 'legacy', summary, weeks: null }
    if (projection.state === 'invalid') return { state: 'weeksInvalid', summary, weeks: null }
    return { state: 'ready', summary, weeks: projection }
  }

  return { summarizeFeedback, projectFeedbackWeeks, researchFeedbackView }
})
