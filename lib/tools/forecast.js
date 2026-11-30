// lb_forecast: create / settle / list forecast records. Prices, forecasts,
// evidence confidence and persistence are injected so every branch is testable
// without a market feed or the filesystem.

export const FORECAST_DESCRIPTION =
  '写下可结算的预判（把观点变成账），或结算到期预判。action=create 需要 symbol/direction/horizonDays/confidence；' +
  'direction 是 up / down / sideways，targetPrice 可选（给了就按结算价是否达到目标价判定，没给按结算价相对基准价的方向判定；不看盘中是否短暂触及）。' +
  'action=settle 用当时的实际价格结算，结算结果会反馈到置信度系数：长期判错的人拿不到高置信度。' +
  '可以挂在某条管线上（pipeline 或 crew 凭证），list 时按线看命中率；不挂=全账户级。'

export const FORECAST_PARAMETERS = {
  action: { type: 'string', required: true, description: 'create / settle / list。' },
  pipeline: { type: 'string', description: '这条预判算哪条管线的（create/list 用）；不填=全账户级。' },
  crew: { type: 'string', description: '团队凭证 token：create 时自动记到该团队的管线。' },
  symbol: { type: 'string', description: '标的代码（create 必填）。' },
  role: { type: 'string', description: 'short / long / allocator，默认 allocator。' },
  direction: { type: 'string', description: 'up / down / sideways。' },
  targetPrice: { type: 'number', description: '目标价（可选）。' },
  horizonDays: { type: 'number', description: '预判周期（天），1~365。' },
  confidence: { type: 'number', description: '这条预判的置信度（0.5~1），同样按证据封顶。' },
  evidenceIds: { type: 'array', description: '支撑这条预判的证据编号。' },
  thesis: { type: 'string', description: '一句话理由（≤800 字）。' },
  forecastId: { type: 'string', description: 'settle 用，例如 F000001。' },
  price: { type: 'number', description: 'settle 用：结算价；不填则按最新行情。' },
}

const clone = (value) => JSON.parse(JSON.stringify(value))

export function createForecastTool({
  forecastsState,
  forecastsFile,
  saveForecasts,
  scopePipeline,
  confidenceFor,
  confidenceLines,
  marketPriceOf,
  basePriceChoice,
  forecastBaseLine,
  settlePriceChoice,
  settleSkewNote,
  createForecast,
  settleForecast,
  recordForecastSamples,
  forecastStats,
  audit,
  auditFile,
  price,
  pct,
  ts,
  table,
  now = Date.now,
}) {
  return async function forecast(args) {
    const action = String(args.action || '').trim().toLowerCase()

    if (action === 'create') {
      const symbol = String(args.symbol || '').trim().toUpperCase()
      const role = String(args.role || 'allocator').trim().toLowerCase()
      const pipelineId = scopePipeline(args.pipeline, args.crew)
      const info = confidenceFor(role, symbol, args.confidence, args.evidenceIds, pipelineId)
      if (!info.resolved.ok) throw new Error(`[${info.resolved.code}] ${info.resolved.message}`)

      // The base price decides whether the call made money, so it comes from a market
      // feed whenever one is reachable; a caller-supplied price is a marked fallback.
      const { price: basePrice, source: baseSource, sourceKind: baseSourceKind } = basePriceChoice(
        await marketPriceOf(symbol),
        args.price,
      )

      const forecastsBefore = clone(forecastsState)
      const result = createForecast(forecastsState, {
        symbol,
        role,
        pipelineId,
        direction: args.direction,
        targetPrice: args.targetPrice,
        horizonDays: args.horizonDays,
        confidence: Number(args.confidence),
        effectiveConfidence: info.resolved.effective,
        evidenceIds: Array.isArray(args.evidenceIds) ? args.evidenceIds : [],
        evidenceSnapshot: info.snapshot,
        evidenceProfile: info.profile,
        basePrice,
        // Where the base came from decides whether a settled call is a strong
        // sample (market feed) or the caller grading its own homework.
        baseSource: baseSourceKind,
        thesis: args.thesis,
        now: now(),
      })
      if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
      if (!saveForecasts(forecastsFile, forecastsState)) {
        Object.assign(forecastsState, forecastsBefore)
        throw new Error(`[SAVE_FAILED] 预判没能写入 ${forecastsFile}，本次记录不生效。`)
      }
      audit(auditFile, {
        event: 'forecast.created',
        forecastId: result.item.id,
        symbol,
        direction: result.item.direction,
        confidence: result.item.confidence,
        basePrice,
        baseSource,
        dueAt: result.item.dueAt,
        pipelineId: result.item.pipelineId,
      })
      return [
        `预判 ${result.item.id} 已记录：${symbol} ${result.item.direction}，${result.item.horizonDays} 天后（${ts(result.item.dueAt)}）结算`,
        forecastBaseLine({ price: basePrice, source: baseSource, targetPrice: result.item.targetPrice }, { price }),
        ...confidenceLines(info, symbol),
        `理由：${String(args.thesis || '（未写）').slice(0, 160)}`,
      ].join('\n')
    }

    if (action === 'settle') {
      const forecastId = String(args.forecastId || '').trim().toUpperCase()
      const known = forecastsState.items.find((item) => item.id === forecastId)
      if (!known) throw new Error(`[NOT_FOUND] 没有预判 ${forecastId}。`)
      // A settled forecast decides the model's calibration, so the price must come from a
      // market feed. A caller-supplied price is only a last resort (and gets marked as such).
      const callerPrice = Number(args.price) > 0 ? Number(args.price) : null
      const market = await marketPriceOf(known.symbol)
      const { settlePrice, priceSource } = settlePriceChoice(market, args.price)
      if (!settlePrice) {
        throw new Error('结算需要一个价格：本机行情源拿不到价时，才由调用方给 price（会被标成「调用方提供」并写进审计）。')
      }
      const skewNote = settleSkewNote({
        callerPrice,
        marketPrice: market?.price,
        price,
        pct,
      })
      const forecastsBefore = clone(forecastsState)
      const result = settleForecast(forecastsState, forecastId, { price: settlePrice, now: now(), priceSource })
      if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
      if (!saveForecasts(forecastsFile, forecastsState)) {
        Object.assign(forecastsState, forecastsBefore)
        throw new Error(`[SAVE_FAILED] 结算结果没能写入 ${forecastsFile}。`)
      }
      // A settled forecast is a labelled sample: it belongs in the model ledger.
      recordForecastSamples()
      audit(auditFile, {
        event: 'forecast.settled',
        forecastId,
        outcome: result.item.outcome,
        price: settlePrice,
        priceSource,
        callerPrice: callerPrice === settlePrice ? null : callerPrice,
        returnPct: result.item.returnPct,
      })
      const stats = forecastStats(forecastsState, { role: result.item.role })
      return [
        `${forecastId} 结算为「${result.item.outcome === 'win' ? '判对' : result.item.outcome === 'loss' ? '判错' : '持平'}」：` +
          `${result.item.symbol} ${result.item.direction}，结算价 ${price(settlePrice)}（来源：${priceSource}）` +
          (result.item.returnPct === null ? '' : `，区间涨跌 ${(result.item.returnPct * 100).toFixed(2)}%`),
        ...(skewNote ? [skewNote] : []),
        `该角色（${result.item.role}）已结算 ${stats.settled} 条` +
          (stats.flats ? `（另有 ${stats.flats} 条持平，不计分）` : '') +
          `，命中率 ${stats.hitRate === null ? '—' : `${(stats.hitRate * 100).toFixed(0)}%`}，` +
          `下次置信度系数 ${stats.delta >= 0 ? '+' : ''}${(stats.delta * 100).toFixed(0)} 个百分点。`,
      ].join('\n')
    }

    if (action !== 'list') throw new Error('action 只能是 create / settle / list。')
    const at = now()
    const scope = scopePipeline(args.pipeline, args.crew)
    const items = forecastsState.items
      .filter((item) => !scope || !item.pipelineId || String(item.pipelineId).toUpperCase() === scope)
      .slice(-30)
    const rows = [
      ['ID', '标的', '角色', '归属', '方向', '置信', '写于', '到期', '结果'],
      ...items.map((item) => [
        item.id,
        item.symbol,
        item.role,
        item.pipelineId || '全账户',
        item.direction,
        `${(item.confidence * 100).toFixed(0)}%`,
        ts(item.createdAt),
        ts(item.dueAt),
        item.outcome || (item.dueAt <= at ? '已到期未结算' : '进行中'),
      ]),
    ]
    const stats = forecastStats(forecastsState, { pipelineId: scope, now: at })
    return [
      table(rows),
      '',
      `口径${scope ? `：${scope} 自己的 + 全账户级` : '：全账户'}｜已结算 ${stats.settled} 条，命中率 ${stats.hitRate === null ? '—' : `${(stats.hitRate * 100).toFixed(0)}%`}，Brier ${stats.brier === null ? '—' : stats.brier}。`,
      '到期预判要及时 settle，否则校准一直是空的。',
    ].join('\n')
  }
}
