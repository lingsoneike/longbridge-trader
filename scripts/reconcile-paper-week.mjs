// Repository-only audit. No plugin startup, profile discovery or account API.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { managedPaperShape } from '../lib/paper.js'
import { reconcilePaperWeek } from '../lib/paper-week-reconcile.js'
import { hkWeekSummary, paperWatchCheck } from './check-paper-watch.mjs'

const DAY = 86_400_000
const UTC8 = 8 * 3_600_000
const LEDGER_MESSAGE = '本地模拟账本不可用；未核实'
const CHANGE_MESSAGE = '本地模拟账本在读取期间发生变化；未核实'
const CHECK_MESSAGE = '本地模拟检查记录不可用；未核实'
const CONSISTENT_MESSAGE = '上周核对证据不一致；未核实'
const SAFE_CHECK_MESSAGES = new Set([
  '已超出保留范围', '本周无匹配检查记录', CHECK_MESSAGE,
  '复验指纹不符；不能沿用原结论', '截止时间须为已到达的北京时间整分钟',
  '用法：node scripts/check-paper-watch.mjs <账本绝对路径> <检查库绝对路径> YYYY-MM-DDTHH:mm+08:00 [sha256] [--hk-close] [--hk-week]',
])
const localMinute = ms => new Date(ms + UTC8).toISOString().slice(0, 16) + '+08:00'
const localIso = ms => new Date(ms + UTC8).toISOString().slice(0, 19) + '+08:00'
const dateOf = ms => new Date(ms + UTC8).toISOString().slice(0, 10)

function readLedger(path) {
  try {
    const bytes = readFileSync(path)
    const raw = JSON.parse(bytes.toString('utf8'))
    if (!managedPaperShape(raw) || typeof raw.createdAt !== 'string' ||
        !Number.isFinite(Date.parse(raw.createdAt))) throw new Error()
    return { raw, sha256: createHash('sha256').update(bytes).digest('hex') }
  } catch {
    throw new Error(LEDGER_MESSAGE)
  }
}

function describeLedger(ledger) {
  const status = {
    matched: '一致，七日与整周按币种及成交计划核对相符（金额绝对差小于 0.000001，字段按未舍入值比较）。',
    different: `存在可确认差异 ${ledger.differences.length} 项，差异字段与两侧数值列于 differences；不能据此推断漏单、收益率或资金安全。`,
    incomplete: `资料不足（原因码：${ledger.reasons.join('、')}），有效小计仅覆盖可核对记录，未知金额不按零处理，不能据此判断一致或漏单。`,
    empty: '完整周无成交记录（影子单不计）。',
  }[ledger.status]
  if (!status) throw new Error(CONSISTENT_MESSAGE)
  return `账本（全币种）：${status}` +
    `活动与费用按提交计划，已实现损益按账本归属且不重复扣费；不含影子单、分红、持仓浮盈及收益率。` +
    '仅按本地模拟现存账本重算北京时间上周一至周日，不是历史快照，也不是第二个独立数据源。'
}

/** One now, one ledger snapshot, one matching HK week receipt. */
export function reconcilePaperWeekCommand(args, now = Date.now()) {
  const [paper, file, expected] = args
  if (![2, 3].includes(args.length) || !isAbsolute(paper) || !isAbsolute(file) ||
      (args.length === 3 && !/^[a-f0-9]{64}$/.test(expected))) {
    throw new Error('用法：node scripts/reconcile-paper-week.mjs <账本绝对路径> <检查库绝对路径> [原检查sha256]')
  }
  if (!Number.isFinite(now)) throw new Error(CONSISTENT_MESSAGE)
  const today = Math.floor((now + UTC8) / DAY) * DAY - UTC8
  const monday = today - ((new Date(today + UTC8).getUTCDay() + 6) % 7) * DAY
  const start = monday - 7 * DAY, end = monday
  const first = readLedger(paper)
  if (Date.parse(first.raw.createdAt) > now) throw new Error(LEDGER_MESSAGE)

  let checked
  try {
    const checkArgs = [paper, file, localMinute(end), ...(expected ? [expected] : [])]
    checked = paperWatchCheck(checkArgs, now)
  } catch (err) {
    const message = typeof err?.message === 'string' && SAFE_CHECK_MESSAGES.has(err.message)
      ? err.message : CHECK_MESSAGE
    throw new Error(message)
  }
  const last = readLedger(paper)
  if (last.sha256 !== first.sha256 || checked.ledgerSha256 !== first.sha256) throw new Error(CHANGE_MESSAGE)

  let watch
  try {
    watch = hkWeekSummary(checked.receipt)
  } catch {
    throw new Error(CONSISTENT_MESSAGE)
  }
  if (watch.weekEnded !== true || watch.start !== dateOf(start) || watch.cutoff !== localMinute(end) ||
      !Array.isArray(watch.days) || watch.days.length !== 7 ||
      watch.days[0]?.date !== watch.start || watch.days.at(-1)?.date !== dateOf(end - 1)) {
    throw new Error(CONSISTENT_MESSAGE)
  }

  const result = reconcilePaperWeek({ state: first.raw }, { now, ledgerSha256: first.sha256 })
  if (result.start !== localIso(start) || result.until !== localIso(end)) throw new Error(CONSISTENT_MESSAGE)
  const output = {
    mode: result.mode, timeZone: result.timeZone, start: result.start, until: result.until,
    asOf: result.asOf, ledgerSha256: result.ledgerSha256, watch, ledger: result.ledger,
  }
  return { ...output, summary: { ledger: describeLedger(result.ledger), watch: watch.summary } }
}

if (import.meta.main === undefined) throw new Error('需要 Node.js 24.2 或更高的 24.x 版本')
if (import.meta.main) {
  try {
    const now = Date.now()
    console.log(JSON.stringify(reconcilePaperWeekCommand(process.argv.slice(2), now), null, 2))
  } catch (err) {
    console.error(err.message)
    process.exitCode = 1
  }
}
