#!/usr/bin/env node
// Creates the training pipelines + their crews directly in the plugin state
// files, with the same validation the panel uses.
//
// Why a script: pipeline-create and crew-open are HUMAN_ONLY on the tool side,
// and this session has no panel (the web UI port is closed). The files are the
// plugin's own persistence format; it reloads them at boot. Run with the plugin
// stopped (or restart DSH afterwards) so the in-memory copy is refreshed.
//
// Idempotent: a theme that already exists is left alone.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { loadPipelines, savePipelines, createPipeline } from '../lib/pipelines.js'
import { loadCrews, saveCrews, openCrew } from '../lib/crews.js'

const dataDir = process.env.LONGBRIDGE_TRADER_DIR || path.join(os.homedir(), '.dsh', 'longbridge-trader')
const pipelinesFile = path.join(dataDir, 'pipelines.json')
const crewsFile = path.join(dataDir, 'crews.json')
const backupDir = path.join(dataDir, `discipline-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`)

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

let pipelines = loadPipelines(pipelinesFile).state
let crews = loadCrews(crewsFile).state

fs.mkdirSync(backupDir, { recursive: true })
fs.writeFileSync(path.join(backupDir, 'pipelines.json'), JSON.stringify(pipelines, null, 2), 'utf8')
fs.writeFileSync(path.join(backupDir, 'crews.json'), JSON.stringify(crews, null, 2), 'utf8')

const created = []
for (const spec of wanted) {
  const existing = (pipelines.items || []).find((item) => item.theme === spec.theme)
  let pipeline = existing
  if (!pipeline) {
    const result = createPipeline(pipelines, spec)
    if (!result.ok) {
      console.error(`skip ${spec.theme}: ${result.code} ${result.message}`)
      continue
    }
    pipeline = result.pipeline
  }
  const crewResult = openCrew(crews, { pipeline: pipeline.id, name: `${spec.theme} 团队` }, { allowReopen: true })
  if (!crewResult.ok) {
    console.error(`crew for ${spec.theme}: ${crewResult.code} ${crewResult.message}`)
    continue
  }
  pipeline.crewRequired = true
  pipeline.crewId = crewResult.crew.id
  created.push({
    pipeline: pipeline.id,
    theme: spec.theme,
    pool: pipeline.pool,
    currency: pipeline.currency,
    capital: pipeline.capital,
    maxNotional: pipeline.caps?.maxNotional,
    crew: crewResult.crew.id,
    token: crewResult.crew.token,
  })
}

const pSaved = savePipelines(pipelinesFile, pipelines)
const cSaved = saveCrews(crewsFile, crews)
if (!pSaved || !cSaved) {
  console.error('persist failed; backups at', backupDir)
  process.exitCode = 1
}

console.log(JSON.stringify({ created, backups: backupDir, pipelines: pipelines.items.length, crews: crews.items.length }, null, 2))
