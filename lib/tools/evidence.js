// lb_evidence: register / list / drop evidence. The tool owns the argument and
// text surface; storage, verification and scoring stay in their own modules and
// are passed in, which keeps this handler free of the SDK and filesystem.

export const EVIDENCE_DESCRIPTION =
  '登记/查看/删除「判断依据」的来源，并按来源可靠性和时效打分。action=add 时给 url 或 title，' +
  '系统按域名分级：交易所/监管披露 0.95 > 公司公告 0.90 > 通讯社 0.80 > 门户媒体 0.60 > 社交 0.35 > 模型推理 0.30；' +
  '越旧越打折（半衰期从几小时到一个月）。同一站点只按最好的一条计。这些分数决定 lb_propose 能申报的最高置信度。' +
  'action=list 看已登记证据与某标的的证据强度；action=drop 删掉一条。' +
  '证据可以挂在某条管线上（pipeline 或 crew 凭证），那条线的置信度才吃这份加分；不挂=全账户级，所有管线都能用。'

export const EVIDENCE_PARAMETERS = {
  action: { type: 'string', required: true, description: 'add / list / drop。' },
  pipeline: {
    type: 'string',
    description: '这条证据算哪条管线的功课（例如 PL000001）；不填=全账户级，所有管线都能用。',
  },
  crew: {
    type: 'string',
    description: '团队凭证 token：用它登记会自动记到该团队的管线上。',
  },
  url: { type: 'string', description: '来源链接（add 用）。短链会被当作来源不明。' },
  title: { type: 'string', description: '这条证据说了什么（add 用，≤200 字）。' },
  summary: { type: 'string', description: '关键数字或结论摘要（≤600 字）。' },
  symbol: { type: 'string', description: '关联标的，例如 700.HK；不填表示对整个市场有效。' },
  direction: { type: 'string', description: 'bullish / bearish / neutral，用来检测来源之间是否互相矛盾。' },
  kind: { type: 'string', description: '强制指定等级：filing / company / wire / media / social / internal / unknown。' },
  publishedAt: { type: 'string', description: '发布时间（ISO 或毫秒时间戳）；不填按现在算。' },
  evidenceId: { type: 'string', description: 'drop 用，例如 E000001。' },
  confirm: { type: 'string', description: 'drop 必须写 DROP。' },
  limit: { type: 'number', description: 'list 最多显示几条，默认 20。' },
}

const clone = (value) => JSON.parse(JSON.stringify(value))

export function createEvidenceTool({
  evidenceState,
  evidenceFile,
  saveEvidence,
  addVerifiedEvidence,
  humanOnly,
  scopePipeline,
  settings,
  audit,
  auditFile,
  aggregate,
  scoreEvidence,
  scopeCounts,
  evidenceCountLine,
  evidenceTableRows,
  clampLimit,
  table,
  now = Date.now,
}) {
  return async function evidence(args) {
    const action = String(args.action || '').trim().toLowerCase()
    if (action === 'drop') humanOnly()
    if (action === 'add') {
      const pipelineId = scopePipeline(args.pipeline, args.crew)
      // Await the URL check before saving: the item's `verified` flag is what
      // later aggregates read, and an unverified source must not persist as if
      // it had been confirmed.
      const evidenceBefore = clone(evidenceState)
      const result = await addVerifiedEvidence(evidenceState, {
        symbol: args.symbol,
        url: args.url,
        title: args.title,
        summary: args.summary,
        publishedAt: args.publishedAt,
        direction: args.direction,
        kind: args.kind,
        now: now(),
        pipelineId,
        settings,
      })
      if (!result.ok) throw new Error(`[${result.code}] ${result.message}`)
      if (!saveEvidence(evidenceFile, evidenceState)) {
        Object.assign(evidenceState, evidenceBefore)
        throw new Error(`[SAVE_FAILED] 证据没能写入 ${evidenceFile}，本次登记不生效。`)
      }
      audit(auditFile, {
        event: 'evidence.added',
        evidenceId: result.item.id,
        symbol: result.item.symbol,
        tier: result.item.tier,
        score: result.item.score,
        url: result.item.url,
        pipelineId: result.item.pipelineId,
      })
      const agg = aggregate(evidenceState.items, { symbol: result.item.symbol, scope: pipelineId })
      return [
        `已登记 ${result.item.id}：${result.item.tierLabel}（基础分 ${result.item.base}，时效系数 ${result.item.freshness.toFixed(2)}，得分 ${result.item.score.toFixed(3)}）`,
        result.item.verified
          ? '链接校验：通过（抓到了页面，按该等级的完整分数计）'
          : `链接校验：未通过／未做（${result.item.verifyNote || 'unverified'}），得分按半价计；` +
            '不能验证的链接不应该撑起高置信度，可换交易所公告或公司公告的直达链接。',
        result.item.url ? `链接：${result.item.url}` : '没有链接：按来源不明处理。',
        result.item.symbol ? `标的：${result.item.symbol}` : '适用范围：全市场',
        result.item.pipelineId
          ? `归属：${result.item.pipelineId}（只有这条线的置信度吃这份加分）`
          : '归属：全账户级（所有管线都能用；想隔离就带 pipeline 或 crew 登记）',
        '',
        `该标的${pipelineId ? `（按 ${pipelineId} 的口径）` : ''}最新证据强度 ${(agg.strength * 100).toFixed(0)}%，独立来源 ${agg.independent} 个，` +
          `最多支撑置信度 ${(agg.cap * 100).toFixed(0)}%` +
          (agg.conflict ? '（来源方向矛盾，已被扣分）' : ''),
      ].join('\n')
    }

    if (action !== 'list') throw new Error('action 只能是 add / list / drop。')
    const symbol = args.symbol ? String(args.symbol).trim().toUpperCase() : null
    const scope = scopePipeline(args.pipeline, args.crew)
    const limit = clampLimit(args.limit, { zeroAsFallback: false })
    const at = now()
    const items = evidenceState.items
      .filter((item) => !symbol || !item.symbol || item.symbol === symbol)
      .filter((item) => !scope || !item.pipelineId || String(item.pipelineId).toUpperCase() === scope)
      .slice(-limit)
    const rows = [['ID', '等级', '得分', '标的', '方向', '时间', '归属', '标题'], ...evidenceTableRows(items, { now: at, scoreEvidence })]
    const agg = aggregate(evidenceState.items, { symbol, scope })
    const counts = scopeCounts(evidenceState.items)
    const countLine = evidenceCountLine(counts)
    return [
      symbol ? `${symbol} 的证据（含全市场证据）：` : scope ? `${scope} 的证据（含全账户级）：` : '全部证据：',
      table(rows),
      '',
      `证据强度 ${(agg.strength * 100).toFixed(0)}%，独立来源 ${agg.independent} 个，最多支撑置信度 ${(agg.cap * 100).toFixed(0)}%` +
        (scope ? `（口径：${scope} 自己的 + 全账户级）` : '') +
        '。',
      agg.unverified > 0
        ? `其中 ${agg.unverified} 条没有通过链接校验（未抓取/内容不匹配），得分按半价计；` +
          (agg.unverifiedCap
            ? '没有任何一条核实过，置信度上限被压到 60%，低于下单门槛——补一条能被抓到的交易所/公司公告链接。'
            : '想拿到更高置信度，优先补能被抓到的原始披露。')
        : '',
      countLine ? `库内分布：${countLine}` : '',
      '把证据编号填进 lb_propose 的 evidenceIds / lb_allocate 的 evidenceIds。',
    ]
      .filter((line) => line !== '')
      .join('\n')
  }
}
