export const STATUS_DESCRIPTION =
  '查看长桥交易插件的当前状态：交易状态（插件模拟盘 / 长桥模拟盘 / 实盘）、凭证是否就绪、风控上限、资金与持仓数。' +
  '任何交易动作之前先调用它，确认模式和限额。不产生任何交易。'

export const STATUS_PARAMETERS = {}

/**
 * lb_status: the single "what is this plugin doing right now" read. Every line
 * is injected data or a description from a sibling lib module, so the whole
 * status can be assembled offline in a test.
 */
export function createStatusTool({
  credentials,
  tokenAudience,
  cliReady,
  currentState,
  settings,
  TOOL_CATALOG,
  visibleTools,
  hiddenToolCount,
  paperOnly,
  epoch = () => 0,
  brokerPaperReadiness = null,
  allowBrokerPaperOrders = false,
  protectionSnapshot,
  protectionRules,
  protectionStatus,
  reconcile,
  journalForDisplay,
  orphanLiveIntents,
  persisted,
  listTickets,
  exportTickets,
  paper,
  auditLedger,
  stateNotes,
  pipelinesOf,
  pipelines,
  crews,
  pools,
  forecastStats,
  forecastsState,
  evidenceState,
  currentModel,
  learning,
  MIN_SAMPLES,
  marketOf,
  tradingDayKey,
  usageLine,
  dailyUsage,
  stateFile,
  limitLine,
  normalizeMarket,
  sessionState,
  auditFile,
  auditHealth,
  money,
  describeCashCheck,
  cashCheck,
}) {
  return async function executeStatus(mode) {
        const captured = epoch()
        const resolved = await credentials()
        const ready = brokerPaperReadiness && await brokerPaperReadiness() === 'paper'
        const journal = await journalForDisplay?.()
        if (epoch() !== captured) throw new Error('账户模式已切换，请重新读取状态。')
        const readOnlyBroker = mode === 'broker-paper' && paperOnly && !allowBrokerPaperOrders
        const audience = resolved.creds ? tokenAudience(resolved.creds) : null
        const cliOn = cliReady()
        const lines = []
        const state = currentState()
        lines.push(`模式：${state.label}（${state.id}）`)
        if (state.id === 'live') {
          lines.push('交易额度：实盘风控限额全部生效（单笔/每日/资金池/管线/持仓数/重复单）。')
        } else if (state.id === 'paper') {
          lines.push('交易额度：插件模拟盘限额生效（单笔/每日/资金池/管线/持仓数/重复单）；面板可刷新当日额度。')
        } else {
          lines.push(allowBrokerPaperOrders ? '长桥模拟盘：仅已登录操作员可在工作区人工审核并提交限价单。' : paperOnly ? '长桥模拟盘只读：可查看资产、持仓和委托，不能提交或撤销订单。' :
            '交易额度：长桥模拟盘不限额（跳过单笔/每日/资金池/管线/持仓数/重复单；仍保留代码/白名单/手数/价位/时段/票据校验）。')
        }
        lines.push(
          `工具暴露：${settings.toolExposure}（已注册 ${visibleTools.size}/${TOOL_CATALOG.length} 个工具` +
            `${hiddenToolCount > 0 ? `，隐藏 ${hiddenToolCount} 个` : ''}）；paperOnly ${allowBrokerPaperOrders ? '已锁定实盘；券商模拟交易仅通过人工面板' : paperOnly ? '已开启，不会向券商提交或撤销任何单' : '未开启'}。`,
        )
        if (settings.toolExposureWarning) lines.push(`工具暴露提示：${settings.toolExposureWarning}`)
        if (brokerPaperReadiness) {
          lines.push(`券商模拟入口：${allowBrokerPaperOrders ? '人工限价下单、撤销本插件委托，以及对符合条件的人工未成交限价单降风险改价' : '只读'}；${ready ? '识别到模拟盘专用凭证（可在面板尝试切换）' : '未识别到模拟盘专用凭证（不能切换）'}；实盘锁定。`)
        }
        lines.push('Agent 调度：长桥交易工作区未启用定时自动交易；调度回执不授予交易权限。')
        const protectionNow = protectionSnapshot()
        const protectionConfig = settings.watchdog.protections
        const enabledRules = protectionRules(protectionConfig)
        const gateNow = journal?.gate ?? reconcile()
        const gateAt = gateNow.at ? new Date(gateNow.at).toISOString() : null
        lines.push(
          gateNow.checked
            ? `对账闸：已对账（版本 ${gateNow.revision}，来源 ${gateNow.source || 'unknown'}${gateAt ? `，最近成功 ${gateAt}` : ''}），` +
                `未解决意图 ${gateNow.unknown} 笔（阈值 ${settings.reconcileUnknownThreshold}）` +
                `${gateNow.lastError ? `；最近一次失败：${gateNow.lastError}` : ''}`
            : readOnlyBroker ? '对账闸：本次进程尚未对账；只读，不允许任何交易操作。' : '对账闸：本次进程尚未对账（broker 模式下开仓会被拒绝，只放行平仓/撤单）',
        )
        if (journal?.unverified) lines.push(`另有 ${journal.unverified} 笔旧委托无法确认属于当前模拟凭证，请核对原账户流水，不要重复提交。`)
        const orphans = orphanLiveIntents(journal?.rows ?? persisted.liveOrders, listTickets().map((ticket) => ticket.id))
        if (orphans.length) {
          lines.push(
            `孤儿单：${orphans.length} 条（券商回报带 lbt: 标记，但本地票据已不存在；只报告，不自动撤）：` +
              orphans
                .slice(0, 5)
                .map((row) => `${row.orderId || '待查'}←${row.ticketId}`)
                .join('，'),
          )
        }
        lines.push(
          `保护策略：${enabledRules.length ? enabledRules.join('、') : '全部关闭（watchdog.protections）'}；` +
            protectionStatus(protectionNow.active),
        )
        lines.push(
          resolved.creds
            ? `凭证：已配置（来源 ${resolved.source}）`
            : `凭证：未配置（${resolved.missing?.[0] ?? '缺少 App Key / Secret / Token'}）` +
                (cliOn ? '；本机长桥 CLI 已登录，行情/持仓/K 线走 CLI' : ''),
        )
        if (resolved.creds) {
          lines.push(
            resolved.source === 'vault(DPAPI)'
              ? '凭证存储：DPAPI 加密保险箱（明文不落盘，工具只回显状态）'
              : '凭证存储：明文文件——可用 lb_vault_seal 加密并移走明文',
          )
          lines.push(
            audience?.kind === 'paper'
              ? '凭证类型：模拟盘 token（lb_papertrading）——只能用于长桥 paper 账户，不能当作实盘'
              : audience?.kind === 'live'
                ? '凭证类型：实盘 token'
                : '凭证类型：未识别（accessToken 不是可解析的 JWT；请确认是长桥 OpenAPI token）',
          )
          if (mode === 'live' && audience?.kind === 'paper') {
            lines.push('⚠️ 当前是实盘模式，但 OpenAPI 凭证是模拟盘 token：实盘执行会被拒绝。请换回实盘 token 或切回模拟盘。')
          }
        }
        // A broken vault silently falls back to plaintext/env; say so instead of
        // claiming the encrypted store is in use.
        if (resolved.vaultBroken) {
          lines.push(
            `⚠️ 保险箱损坏：${resolved.vaultError || 'DPAPI 解密失败'}。已退回${resolved.source ? `「${resolved.source}」` : '降级来源'}，` +
              '请检查保险箱文件或重新 lb_vault_seal；在修好之前不要把「已加密」当真。',
          )
        }
        lines.push(
          cliOn
            ? `CLI：已就绪（本机 longbridge CLI，OAuth 登录有效${settings.cliPath ? `，路径 ${settings.cliPath}` : ''}）`
            : settings.useCli === false
              ? 'CLI：已禁用（useCli: false）'
              : 'CLI：没找到 longbridge 可执行文件（装好后 lb_quote 会自动优先用它）',
        )
        lines.push(
          cliOn
            ? '行情源：长桥 CLI（实时报价、K 线、盘口，本机 OAuth 登录）'
            : resolved.creds
              ? '行情源：长桥 OpenAPI（实时报价、K 线、盘口）'
              : settings.publicQuotes === false
                ? '行情源：无凭证，且公开行情兜底已关闭（publicQuotes: false）'
                : '行情源：腾讯公开行情（免凭据兜底，只读、可能延迟；不接单、不碰账本）',
        )
        if (!readOnlyBroker && ['lb_propose','lb_review','lb_execute_ticket'].every(name => visibleTools.has(name))) {
          lines.push('下单流程：lb_propose → lb_review → lb_execute_ticket（未经审核签名的票据，执行器一律拒绝）')
        }
        const keyLine = '票据签名密钥不落盘：重启后未执行的票据失效，需重新提案'
        const allTickets = exportTickets()
        // Compare each ticket's own exchange day, not UTC midnight: an HK ticket
        // created at 16:30 UTC belongs to today's HK session.
        const todayTickets = allTickets.filter((t) => {
          const stamp = Date.parse(t.createdAt)
          if (!Number.isFinite(stamp)) return false
          const market = marketOf(t.fields?.symbol || t.symbol)
          return tradingDayKey(market, stamp) === tradingDayKey(market)
        }).length
        lines.push(
          `状态：票据 ${allTickets.length} 张（今日新提案 ${todayTickets} 张），当日计数 ${usageLine(dailyUsage())}（上限 ${settings.maxDailyOrders} 笔/币种）已落盘；${keyLine}，文件 ${stateFile}`,
        )
        if (mode === 'paper') lines.push(describeCashCheck(cashCheck({ state: paper.state, initialCash: paper.initialCash })))
        const auditSummary = auditLedger.summary()
        lines.push(
          `调用审计：本次启动 ${auditSummary.sinceBoot?.calls ?? auditSummary.calls} 次调用，错误 ${auditSummary.sinceBoot?.errors ?? auditSummary.errors} 次，慢调用 ${auditSummary.sinceBoot?.slow ?? auditSummary.slow} 次（最近 500 次中错误 ${auditSummary.errors} 次）` +
            (auditSummary.lastError ? `；写审计文件失败：${auditSummary.lastError}` : '') +
            `；最近${auditSummary.recent.length ? '：' : '无记录'}${auditSummary.recent
              .slice(-3)
              .map((row) => `${row.tool}${row.ok ? '' : `[${row.code ?? 'ERROR'}]`} ${row.ms ?? '?'}ms`)
              .join('，')}`,
        )
        for (const note of stateNotes) lines.push(`状态提示：${note}`)
        const pipelineAll = pipelinesOf(pipelines)
        const pipelineOn = pipelineAll.filter((pipeline) => pipeline.enabled !== false).length
        const crewAll = Array.isArray(crews.items) ? crews.items : []
        const crewOn = crewAll.filter((crew) => crew.enabled !== false).length
        lines.push(
          `管线：${pipelineAll.length} 条（启用 ${pipelineOn}，上限 12；其中 ${pipelineAll.filter((item) => item.crewRequired).length} 条由团队接管）` +
            (!readOnlyBroker && visibleTools.has('lb_propose') ? '；lb_propose 必须指定 pipeline（或带 crew 凭证），白名单外的标的直接拒' : '') +
            (!pipelineAll.length ? '；还没有计划，可在面板中创建' : ''),
        )
        lines.push(
          `团队：${crewAll.length} 个（启用 ${crewOn}）；一条管线一个团队` + (visibleTools.has('lb_crew') ? '，用 lb_crew open 拿提示词' : '') +
            (crewAll.length ? '' : '；还没有团队'),
        )
        lines.push(
          `资金池：短线 ${(pools.weights.short * 100).toFixed(0)}% / 长线 ${(pools.weights.long * 100).toFixed(0)}%` +
            (mode === 'live' ? '（实盘只作建议）' : mode === 'broker-paper' ? '（插件配置，不代表券商可用资金）' : '（模拟盘按池限额）') +
            (visibleTools.has('lb_pools') ? '，用 lb_pools 看额度' : ''),
        )
        const forecastStatsAll = forecastStats(forecastsState, {})
        lines.push(
          `置信度：下限 ${(settings.minConfidence * 100).toFixed(0)}%，目标 ${(settings.targetConfidence * 100).toFixed(0)}%` +
            `（按证据封顶${visibleTools.has('lb_evidence') ? '，lb_evidence 登记来源' : ''}）；证据 ${evidenceState.items.length} 条，预判 ${forecastStatsAll.total} 条` +
            (forecastStatsAll.settled ? `，已结算命中率 ${(forecastStatsAll.hitRate * 100).toFixed(0)}%` : ''),
        )
        const model = currentModel()
        const settledSamples = (learning.samples || []).filter((x) => x.win === true || x.win === false)
        const shadowFilled = (paper.state.orders || []).filter((o) => o.book === 'shadow' && o.status === 'Filled').length
        lines.push(
          `置信度模型：${model.label}（第 ${model.generation || 0} 代，来源 ${model.source}）；校准样本 ${settledSamples.length} 条` +
            `（拟合门槛 ${MIN_SAMPLES} 条）；影子单 ${shadowFilled} 笔已成交（实盘模式下低置信度自动进模拟账本）`,
        )
        lines.push(`允许市场：${(settings.allowedMarkets || []).join(' / ')}`)
        lines.push(`单笔名义金额上限：${limitLine(settings.maxOrderNotional)}（按标的货币，不换算汇率）`)
        lines.push(`每日下单上限：${settings.maxDailyOrders} 笔（按币种分别计数，今日：${usageLine(dailyUsage())}）`)
        lines.push(`每日名义金额上限：${limitLine(settings.maxDailyNotional)}（按币种记账，不跨币种相加）`)
        const sessionLine = (settings.allowedMarkets || [])
          .map((value) => normalizeMarket(value))
          .filter(Boolean)
          .map((market) => {
            const clock = sessionState(market, Date.now(), { holidays: settings.marketHolidays })
            return `${market} ${clock.open ? '开市中' : clock.reason || '休市'}（${clock.date} ${clock.time}）`
          })
          .join('｜')
        lines.push(`交易时段：${sessionLine || '—'}${settings.allowOffHoursOrders ? '；allowOffHoursOrders 已开（市价单可场外提交，不建议）' : ''}`)
        lines.push(
          `模拟盘成本：按真实费率表收佣金/印花税/征费/结算费与 SEC/TAF，外加 ${settings.slippageBps} bps 逆向滑点；` +
            `限价挂单 ${Math.round(settings.orderTtlMs / 3600000)} 小时不过期就作废，买入挂单预先冻结现金`,
        )
        lines.push(`审计日志：${auditFile}`)
        const auditState = auditHealth()
        if (auditState && auditState.failures > 0) {
          lines.push(
            `  最近写入失败 ${auditState.failures} 次（最近：${auditState.lastError?.path || auditFile} — ${auditState.lastError?.message || '未知'}）。` +
              '成交仍照常执行，但审计记录会缺；请修好该路径的写权限。',
          )
        }
        if (mode === 'paper') {
          const cash = Object.entries(paper.state.cash)
            .filter(([, v]) => v !== 0)
            .map(([c, v]) => `${c} ${money(v)}`)
            .join(' | ')
          lines.push(`模拟盘现金：${cash || '—'}`)
          lines.push(`模拟盘持仓：${paper.positions().length} 只；账本：${paper.file}`)
          if (paper.recovered) {
            lines.push(`注意：原账本无法解析，已改名保留为 ${paper.recovered}，当前按空账本运行。`)
          }
        } else if (mode === 'broker-paper' && (paperOnly || allowBrokerPaperOrders)) {
          lines.push('长桥模拟盘与插件模拟账本分开；插件额度与成本假设不代表券商账户状态。')
        } else if (mode === 'broker-paper') {
          lines.push('长桥模拟盘：订单提交到长桥 paper 账户，插件本地账本不记录这些成交。')
          lines.push('模拟盘不限额：单笔/每日/池/管线/持仓数限制已关闭；确认码、手数、价位与时段校验仍然生效。')
        } else {
          lines.push('实盘下单必须带确认码：每张票据在提案时铸一个一次性确认码，随票据一起签名，只显示在面板「最近票据」里，由人读给模型。')
          lines.push(
            `实盘模式下，生效置信度低于 ${(settings.minConfidence * 100).toFixed(0)}% 的提案不拒单：` +
              '会自动改成模拟盘影子单（book=paper，签名锁定），执行时也不可能变成真实订单。',
          )
        }
        if (!resolved.creds && !cliOn) {
          lines.push('')
          lines.push('下一步：装好 longbridge CLI 并登录，或配置 OpenAPI 凭证；否则只能看状态与公开行情。')
        }
        return lines.join('\n')
  }
}
