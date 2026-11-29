// lb_pipeline: the tool side is read-only (list / decisions); create/update/
// enable/disable/remove are human operations in the panel and must stay
// HUMAN_ONLY here. The view helpers are injected so the table can be tested
// without a live panel state.

import { KINDS, RISK_LEVELS, MARKETS, MAX_SYMBOLS } from '../pipelines.js'

export const PIPELINE_DESCRIPTION =
  '管理资金管线：一条管线 = 一笔钱 + 一个方向 + 它自己的团队。' +
  'create 只需要三样：pool（short/long）、capital（这笔钱多少）、theme（方向一句话，例如「港股半导体」「短久期债券」）。' +
  '币种由资金决定（HKD 做港股、USD 做美股、CNH 做 A 股），市场随之固定；标的白名单与资产类别交给这条管线的团队自己定。' +
  '每条管线的单笔/总额/每日笔数/每日名义/持仓数上限按资金自动推导（总额=资金、单笔 25%、每日 4 笔且 50%、持仓 5），也可用 caps 覆盖。' +
  'lb_propose 与 lb_execute_ticket 必须指定管线：白名单外、跨币种、超单笔/每日上限的单一律拒绝（PIPELINE_* 错误码）。' +
  '模拟盘还硬检查总额、持仓数和跨管线冲突；实盘因券商持仓无法按管线归因，这三项明确不检查（输出 enforced:false），不要当成已覆盖。' +
  '白名单是硬约束——插件不识别行业分类，方向要由团队写进 symbols。' +
  '管线有团队时（lb_crew open），下单要带 crew 凭证；但团队凭证只能交易，改白名单/上限/资金一律要人来做。' +
  '工具侧只读：create/update/enable/disable/remove 是人的操作，调用会返回 HUMAN_ONLY；请人在面板里改。' +
  'action=list 只读；create 写资金要 confirm="CAPITAL"，update 要 confirm="UPDATE"（改资金再要 CAPITAL），remove 要 confirm="DELETE"；都写审计。' +
  '新管线的额度之和不能超过所属池的预算（POOL_QUOTA），避免建出一堆永远下不了单的管线。'

export const PIPELINE_PARAMETERS = {
  action: {
    type: 'string',
    required: true,
    description: 'list / create / update / enable / disable / remove / decisions。',
  },
  pipeline: { type: 'string', description: '管线编号，例如 PL000001。' },
  pool: { type: 'string', description: 'create：short（短线池）或 long（长线池）。' },
  capital: {
    type: 'number',
    description: 'create：这条管线的资金，正数（默认币种 HKD）。例如 200000 就是 20 万。',
  },
  currency: { type: 'string', description: 'create：资金币种 HKD / USD / CNH（也接受 CNY 写成 CNH）。' },
  theme: { type: 'string', description: 'create / update：方向一句话，例如「港股半导体」「短久期债券」。' },
  name: { type: 'string', description: 'create / update：管线名字；不填会用方向当名字。' },
  kind: { type: 'string', description: `可选：资产类别，${KINDS.join(' / ')}；不填是 mixed，由团队判断后改。` },
  riskLevel: { type: 'string', description: `可选：风险等级，${RISK_LEVELS.join(' / ')}。` },
  markets: { type: 'array', description: `可选：允许的市场，${MARKETS.join(' / ')}（默认由币种决定）。` },
  symbols: {
    type: 'array',
    description: `create / update：标的白名单（最多 ${MAX_SYMBOLS} 个）。`,
  },
  caps: {
    type: 'object',
    additionalProperties: true,
    description: '可选：覆盖自动推导的上限 {maxNotional, maxOrderNotional, maxDailyOrders, maxDailyNotional, maxPositions}。',
  },
  note: { type: 'string', description: '备注，最多 200 字。' },
  crew: { type: 'string', description: '团队凭证（lb_crew open 生成）。凭证只能交易：带凭证改管线配置会被 CREW_SCOPE 拒绝。' },
  confirm: { type: 'string', description: 'update 需要 UPDATE；改资金需要 CAPITAL；remove 需要 DELETE。' },
}

export function createPipelineTool({
  pipelines,
  humanOnly,
  pipelinesOf,
  pipelineRow,
  pipelineCrew,
  poolLabel,
  describeDirection,
  capitalText,
  money,
  capsText,
  capsByPool,
  recentDecisions,
  ts,
  table,
  NL,
}) {
  return async function pipeline(args) {
    const action = String(args.action || '').trim().toLowerCase()
    const pipelineId = String(args.pipeline || '').trim().toUpperCase()
    if (!['list', 'decisions'].includes(action)) humanOnly()

    const overview = () => {
      const lines = []
      const items = pipelinesOf(pipelines)
      if (!items.length) {
        lines.push(
          '还没有管线。先建一条，例如：',
          'lb_pipeline action=create pool=short name="港股半导体" kind=equity riskLevel=high theme="港股半导体" currency=HKD markets=["HK"] symbols=["700.HK","9988.HK"]',
          '（不设白名单的管线会被 DIRECT_UNSET 直接拒；债券/低风险用 kind=bond + riskLevel=low。）',
        )
        return lines
      }
      const rows = [['编号', '名称', '池', '方向', '资金', '白名单', '持仓市值', '挂单', '今日笔数', '团队', '状态']]
      for (const item of items) {
        const { exposure, daily } = pipelineRow(item)
        const crew = pipelineCrew(item.id)
        rows.push([
          item.id,
          item.name,
          poolLabel[item.pool] || item.pool,
          describeDirection(item.direction),
          item.capital ? `${capitalText(item.capital)}（资金）` : `${money(item.caps?.maxNotional, item.currency)}（额度）`,
          `${item.symbols?.length || 0} 个`,
          money(exposure.marketValue, item.currency),
          `${money(exposure.restingNotional, item.currency)}/${exposure.restingCount}`,
          `${daily.count}/${item.caps?.maxDailyOrders ?? '?'}`,
          crew ? (crew.enabled ? crew.id : `${crew.id}（关闭）`) : '未开',
          item.enabled === false ? '已停用' : '启用',
        ])
      }
      lines.push(table(rows))
      lines.push('', '上限与白名单：')
      for (const item of items) {
        lines.push(
          `  ${item.id} ${item.name}：单笔/总额/每日/每日名义/持仓 ${capsText(item.caps)}` +
            `｜市场 ${(item.markets || []).join('/') || 'HK'}` +
            `｜白名单 ${(item.symbols || []).join(', ') || '（空）'}`,
        )
      }
      const sums = capsByPool(pipelines)
      const poolLines = []
      for (const [poolId, byCurrency] of Object.entries(sums)) {
        const parts = Object.entries(byCurrency).map(([currency, total]) => `${money(total, currency)}`)
        poolLines.push(`${poolLabel[poolId] || poolId} 管线总额度 ${parts.join(' + ')}`)
      }
      if (poolLines.length) {
        lines.push('', ...poolLines, '（管线总额度之和不应超过所属池预算，超出部分会先被池校验拦住。）')
      }
      return lines
    }

    if (action === 'list') {
      return overview().join(NL)
    }

    if (action === 'decisions') {
      const rows = recentDecisions(pipelines, { pipelineId: pipelineId || null, limit: 10 })
      if (!rows.length) return '还没有管线变更记录。'
      return [
        table([
          ['时间', '动作', '管线', '变化'],
          ...rows.map((row) => [
            ts(row.at),
            row.action || '',
            row.pipelineId || '',
            row.after ? `${row.after.name || ''} ${row.after.caps ? capsText(row.after.caps) : ''}` : row.note || '',
          ]),
        ]),
      ].join(NL)
    }

  }
}
