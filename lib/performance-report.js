// The lb_performance report. It used to live inline in the handler, which made
// every wording or column change untestable without booting the plugin. The
// formatting helpers and the pipeline lookup are injected so the report can be
// exercised with a hand-built perf object.

/**
 * @param {object} deps
 * @param {string[]} deps.poolIds
 * @param {(id:string)=>string} deps.poolLabel
 * @param {(value:number, currency?:string)=>string} deps.signed
 * @param {(value:number, currency?:string)=>string} deps.money
 * @param {(value:number)=>string} deps.pct
 * @param {(rows:Array<Array<string>>)=>string} deps.table
 * @param {(perf:object)=>object} deps.calibrationFromTrades
 * @param {(pipelines:object, id:string)=>object|null} deps.pipelineById
 */
export function createPerformanceReport({
  poolIds,
  poolLabel,
  signed,
  money,
  pct,
  table,
  calibrationFromTrades,
  pipelineById,
}) {
  /**
   * @param {object} perf result of performanceOf()
   * @param {{positions?:object, pipelines?:object, days:number}} ctx
   */
  return function performanceReport(perf, { positions = {}, pipelines = null, days }) {
    const lines = [`最近 ${days} 天（模拟盘账本，${perf.totals.fills} 笔成交）`]
    const currencies = perf.totals.currencies || []
    const poolCurrencies = new Map()
    for (const pos of [...Object.values(positions.positions || {}), ...Object.values(positions.shorts || {})]) {
      const id = poolIds.includes(pos.pool) ? pos.pool : 'unassigned'
      if (!poolCurrencies.has(id)) poolCurrencies.set(id, new Set())
      poolCurrencies.get(id).add(String(pos.currency || 'HKD').toUpperCase())
    }

    for (const id of [...poolIds, 'unassigned']) {
      const p = perf.pools[id]
      if (!p.fills && !p.openPositions) continue
      const set = poolCurrencies.get(id)
      // One currency reads naturally; several cannot be added, so leave the
      // unit off and say so instead of stamping the first position's symbol.
      const cur = set && set.size === 1 ? [...set][0] : ''
      lines.push(
        '',
        `${poolLabel[id]}：${p.fills} 笔（买 ${p.buys}／卖 ${p.sells}），已实现 ${signed(p.realized, cur)}`,
        `  胜率 ${p.winRate === null ? '—' : pct(p.winRate)}（${p.wins} 胜 / ${p.losses} 负），费用 ${money(p.commission, cur)}`,
        `  持仓 ${p.openPositions} 个，浮盈 ${signed(p.unrealized, cur)}，吞吐 ${money(p.volume, cur)}`,
        cur === '' && set && set.size > 1 ? '  （这条池混了多个币种，上面的数字不能相加，请看下面的分币种表）' : '',
        p.realizedToday ? `  今日已实现 ${signed(p.realizedToday, cur)}` : '',
      )
    }

    if (currencies.length > 1) {
      lines.push('', '分币种（不做汇率折算）：')
      for (const currency of currencies) {
        const c = perf.byCurrency[currency]
        lines.push(
          `${currency}：已实现 ${signed(c.realized, currency)}，费用 ${money(c.commission, currency)}，持仓浮盈 ${signed(c.unrealized, currency)}`,
        )
      }
    }
    if (perf.totals.fills === 0) {
      lines.push('', '还没有成交记录：先跑几笔模拟盘，再来看结果。')
    }

    // Attribution: a fill carries the ticket, the pool and the evidence tier that
    // authorised it, so PnL can be split by who proposed it and how strong it was.
    const roleRows = Object.entries(perf.byRole || {}).filter(
      ([, r]) => r.fills > 0 || r.wins + r.losses > 0,
    )
    if (roleRows.length) {
      const calib = calibrationFromTrades(perf)
      lines.push('', '按角色（谁提的案）：')
      lines.push(
        table([
          ['角色', '成交', '已平仓', '胜率', '已实现', '校准'],
          ...roleRows.map(([role, r]) => {
            const closes = r.wins + r.losses
            const delta = calib.roles[role]?.delta || 0
            return [
              poolLabel[role] || role,
              String(r.fills),
              String(closes),
              r.winRate === null ? '—' : pct(r.winRate),
              Number(r.realized || 0).toFixed(2),
              closes < calib.minSample
                ? `样本不足 ${closes}/${calib.minSample}`
                : delta === 0
                  ? '0pp'
                  : `${delta > 0 ? '+' : ''}${(delta * 100).toFixed(0)}pp`,
            ]
          }),
        ]),
      )
    }
    const tierRows = Object.entries(perf.byTier || {}).filter(([, t]) => t.closes > 0)
    if (tierRows.length) {
      lines.push('', '按证据等级（哪种来源的判断赚钱）：')
      lines.push(
        table([
          ['证据等级', '已平仓', '胜率', '已实现'],
          ...tierRows.map(([tier, t]) => [
            tier === 'none' ? '无证据' : tier,
            String(t.closes),
            t.winRate === null ? '—' : pct(t.winRate),
            t.realized.toFixed(2),
          ]),
        ]),
      )
    }

    const pipeRows = Object.entries(perf.byPipeline || {}).filter(([, b]) => b.fills > 0)
    if (pipeRows.length) {
      lines.push('', '按管线（哪条管线在赚钱）：')
      lines.push(
        table([
          ['管线', '成交', '已平仓', '胜率', '已实现'],
          ...pipeRows.map(([id, b]) => {
            const pipeline = pipelineById(pipelines, id)
            const closes = b.wins + b.losses
            return [
              pipeline ? `${pipeline.id} ${pipeline.name}` : id,
              String(b.fills),
              String(closes),
              b.winRate === null ? '—' : pct(b.winRate),
              Number(b.realized || 0).toFixed(2),
            ]
          }),
        ]),
      )
    }

    const bookRows = Object.entries(perf.byBook || {}).filter(([, b]) => b.fills > 0)
    if (bookRows.length) {
      lines.push('', '按账本（真实模拟盘 vs 实盘模式下的影子单）：')
      lines.push(
        table([
          ['账本', '成交', '已平仓', '胜率', '已实现'],
          ...bookRows.map(([book, b]) => [
            book === 'shadow' ? '影子单（实盘模式低置信度）' : '模拟盘',
            String(b.fills),
            String(b.closes),
            b.winRate === null ? '—' : pct(b.winRate),
            Number(b.realized || 0).toFixed(2),
          ]),
        ]),
      )
    }

    if (perf.byDay.length) {
      const rows = perf.byDay.slice(-10).map((d) => [
        d.date,
        String(d.fills),
        d.realized ? d.realized.toFixed(2) : '0',
        d.short ? d.short.toFixed(2) : '0',
        d.long ? d.long.toFixed(2) : '0',
      ])
      lines.push('', table([['日期', '成交', '实现盈亏', '短线', '长线'], ...rows]))
    }
    lines.push(
      '',
      `合计：已实现 ${perf.totals.realized.toFixed(2)}，浮盈 ${perf.totals.unrealized.toFixed(2)}，费用合计 ${perf.totals.commission.toFixed(2)}（含佣金/印花税/征费/结算费，各币种分开记，未做汇率折算）`,
    )
    return lines.filter((line) => line !== '').join('\n')
  }
}
