// What the panel may show for a given trading mode.
//
// Every card asks this table instead of comparing `mode === 'live'` on its own.
// Keeping it in one pure module is deliberate: a wrong capability here is what
// let the旧 panel draw the local ledger's numbers while the user was trading a
// broker account, and a pure function is cheap to pin down with tests.

export const CAPABILITY_KEYS = [
  'ledger',
  'orders',
  'cancel',
  'limits',
  'pools',
  'guard',
  'rebalance',
  'performance',
  'confirmCode',
  'shadowBook',
]

/**
 * Capabilities for one mode id (`paper` / `broker-paper` / `live`).
 *
 * @param {'paper'|'broker-paper'|'live'} kind
 * @param {{ brokerPaperReadOnly?: boolean }} [options]
 * @returns {{
 *   ledger: 'local'|'broker',
 *   orders: 'local'|'broker',
 *   cancel: 'local'|'broker-own'|'none',
 *   limits: boolean,
 *   pools: 'enforced'|'advisory',
 *   guard: 'apply'|'report',
 *   rebalance: 'apply'|'none',
 *   performance: 'local'|'broker',
 *   confirmCode: boolean,
 *   shadowBook: boolean,
 * }}
 */
export function capabilitiesFor(kind, { brokerPaperReadOnly = false } = {}) {
  const broker = kind === 'live' || kind === 'broker-paper'
  const localBook = kind === 'paper'
  return {
    // 持仓/现金/市值来自哪里
    ledger: broker ? 'broker' : 'local',
    // 挂单列表来自哪里
    orders: broker ? 'broker' : 'local',
    // 只能撤本插件提交的券商单，券商端人工单归人
    cancel: kind === 'broker-paper' && brokerPaperReadOnly ? 'none' : broker ? 'broker-own' : 'local',
    // 单笔/每日闸门是否生效（= state.limits）
    limits: localBook || kind === 'live',
    // 只有本地账本能按池扣预算；券商持仓无法归因到池
    pools: localBook ? 'enforced' : 'advisory',
    // 券商持仓只能报警，自动平仓只在本地账本
    guard: broker ? 'report' : 'apply',
    // 券商持仓没有池归属，漂移算不出来
    rebalance: localBook ? 'apply' : 'none',
    // 业绩数字的来源
    performance: broker ? 'broker' : 'local',
    // 实盘执行要人读一次性确认码
    confirmCode: kind === 'live',
    // 实盘里 park 到 paper 账本的单才是影子单
    shadowBook: kind === 'live',
  }
}
