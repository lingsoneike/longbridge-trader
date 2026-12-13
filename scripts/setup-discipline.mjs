#!/usr/bin/env node
// The historical direct file writer is retired. A detached preview is still
// available to help enter the same specs through the authenticated panel.
import { defaultPipelines, createPipeline } from '../lib/pipelines.js'
import { defaultCrews, openCrew } from '../lib/crews.js'

if (process.argv.length !== 3 || process.argv[2] !== '--preview') {
  console.error('LEGACY_SCOPE_WRITE_DISABLED: use the authenticated Longbridge panel; --preview reads no profile data')
  process.exit(1)
}

const wanted = [
  { pool: 'short', capital: 60000, theme: '港股AI算力短线', kind: 'equity', riskLevel: 'high',
    symbols: ['700.HK', '9988.HK', '0981.HK', '1810.HK'],
    note: 'AI/算力链，放量突破才做，跌破 5 日线止损；单笔不超过管线额度 40%。' },
  { pool: 'short', capital: 50000, theme: '港股生物医药短线', kind: 'equity', riskLevel: 'high',
    symbols: ['1801.HK', '2269.HK', '6160.HK'],
    note: '事件驱动（临床/授权/集采），只在有公告催化时做，隔日不及预期即走。' },
  { pool: 'short', capital: 50000, theme: '港股消费复苏短线', kind: 'equity', riskLevel: 'medium',
    symbols: ['9633.HK', '2331.HK', '2020.HK'],
    note: '跟踪社零与门店数据，做 3~5 日波段，跌破入场日低点离场。' },
  { pool: 'long', capital: 100000, theme: '港股高股息红利', kind: 'equity', riskLevel: 'low',
    symbols: ['0941.HK', '0005.HK', '0883.HK', '1398.HK'],
    note: '股息率优先，分红覆盖成本；单笔不超过管线额度 25%，持有 3 个月以上。' },
  { pool: 'long', capital: 80000, theme: '港股公用事业长线', kind: 'equity', riskLevel: 'low',
    symbols: ['0002.HK', '0003.HK', '1038.HK'],
    note: '受监管公用事业，现金流稳定；只在估值分位偏低时加仓。' },
  { pool: 'long', capital: 80000, theme: '港股互联网龙头长线', kind: 'equity', riskLevel: 'medium',
    symbols: ['700.HK', '9988.HK', '3690.HK', '9618.HK'],
    note: '龙头平台，按季度财报与回购节奏持有；单一标的不超过管线额度 35%。' },
]

const pipelines = defaultPipelines()
const crews = defaultCrews()
const proposals = []
for (const spec of wanted) {
  const result = createPipeline(pipelines, spec)
  if (!result.ok) throw new Error(`Invalid training spec: ${result.code}`)
  const { pipeline } = result
  const crew = openCrew(crews, { pipeline: pipeline.id, name: `${spec.theme} 团队` })
  if (!crew.ok) throw new Error(`Invalid training team: ${crew.code}`)
  proposals.push({ ...spec, currency: pipeline.currency, caps: pipeline.caps, teamName: crew.crew.name })
}

console.log(JSON.stringify({ previewOnly: true, proposals }, null, 2))
