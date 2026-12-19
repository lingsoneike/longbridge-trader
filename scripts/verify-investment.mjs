// Reproducible non-visual checks only. No host login, real CLI, broker, or model.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const root = fileURLToPath(new URL('../', import.meta.url))
const text = name => readFileSync(join(root,name),'utf8').replaceAll('\r\n','\n')
const checks = {
  A01:['unit/workbench','unit/assistant-home','blackbox/agent-panel-handoff'],
  A02:['unit/research-native-adapter','unit/research-native-worker','unit/research-native-bootstrap',
    'unit/research-runtime','unit/research-identity','unit/research-wire-v2','unit/research-windows-sdk-pipes',
    'unit/research-job-tree','unit/research-windows-pins','desktop/research-runtime-quadrants.test'],
  A03:['unit/knowledge-references','unit/research-drafts','unit/timed-research',
    'unit/research-claim-atomic','unit/research-claim-keys','unit/research-claim-clocks','unit/research-claim-faults'],
  A04:['unit/broker-credentials','unit/agent-paper-pairing-tool','unit/agent-paper-binding','unit/agent-paper-confirmation','unit/agent-paper-approval','unit/agent-paper-management','unit/reconcile','unit/reconcile-gate','unit/snapshot-reconcile',
    'unit/live-sync','unit/live-journal','unit/sdk','unit/tool-status','unit/tool-orders','unit/tool-cancel-order','unit/tickets','blackbox/account-switch',
    'blackbox/local-paper-operator','blackbox/broker-paper-operator','blackbox/submit-crash'],
  A05:['unit/research-tape','unit/research-opening'],
  A06:['unit/research-release','unit/research-model-transport','unit/research-credential-worker','unit/research-feedback',
    'blackbox/timed-research-records','blackbox/research-runtime-diagnosis','blackbox/research-runtime-drift',
    'blackbox/research-runtime-cold','blackbox/research-runtime-tape'],
  A07:['unit/team-diagnosis','unit/observe','blackbox/timed-research'],
  B01:['unit/simulation-watch','unit/watch-history','unit/check-paper-watch','blackbox/simulator-observe'],
  B02:['unit/paper-period-report','unit/paper-fill-days','unit/paper','unit/fill-model','unit/reconcile-paper-week'],
  B03:['unit/team-runtime','blackbox/paper-team-continuity','blackbox/research-claim-host'],
  C01:['unit/paper-evaluation','unit/paper-cycle-fees','unit/tool-performance','unit/performance-report'],
  C02:['unit/paper-team-attribution','unit/team-learning','blackbox/team-paper-operator'],
  C03:['unit/forecast-review','unit/outlook-report','unit/tool-outlook','unit/outlook','unit/confidence-eval','blackbox/forecast-review'],
  D01:['unit/learning','unit/tool-learn'],
  D02:['unit/paper-trial','blackbox/paper-trial'],
}
const commands = Object.entries(checks).flatMap(([id,files]) => files.map(file=>[id,`test/${file}.mjs`]))
for (const setup of ['fresh','existing']) commands.push(['B03',`test/blackbox/research-claim-race.mjs ${setup}`])
for (const name of ['test/architecture.mjs','test/exposure.mjs','scripts/check-schema.mjs','scripts/gen-tool-docs.mjs --check','scripts/build-ui.mjs --check']) {
  commands.push(['基础',name])
}
const goals = text('docs/investment-goals.md'), log = text('docs/investment-acceptance.md')
const ids = [...goals.matchAll(/^\| ([A-Z]\d\d) \|/gm)].map(m=>m[1])
assert.deepEqual(ids,Object.keys(checks),'Design IDs and check groups differ')
for (const id of ids) assert.match(log,new RegExp(`^(?:\\| ${id} \\||#{2,3} .*?\\b${id}\\b)`, 'm'),`No acceptance entry for ${id}`)
for (const file of [goals,log]) for(const [,link] of file.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
  if (!link.includes(':')) readFileSync(join(root,'docs',link))
}

function fingerprint() {
  const paths=['index.js','client.js','package.json','cordis.patch.yml','README.md','docs/investment-goals.md']
  for (const dir of ['lib','ui','locale','scripts','test']) {
    for (const name of readdirSync(join(root,dir),{recursive:true})) {
      if (/\.(?:js|mjs|cs|json|yml)$/.test(name)) paths.push(`${dir}/${name.replaceAll('\\','/')}`)
    }
  }
  const hash=createHash('sha256')
  for (const name of paths.sort()) hash.update(JSON.stringify([name,text(name)])+'\n')
  return hash.digest('hex')
}
const digest=fingerprint()
const args=process.argv.slice(2)
if(args[0]==='--check') {
  assert(args.length===2 && /^run-[0-9TZ-]+\.md$/.test(args[1]),'Expected a receipt filename')
  const saved=text(`docs/evidence/${args[1]}`)
  assert(saved.includes(`SHA256: ${digest}\n`),'Source changed, rerun acceptance')
  assert(saved.includes(`- 结果：通过；已执行 ${commands.length}/${commands.length} 条命令；检查期间内容未变化。\n`),'Invalidated run')
  const rows=saved.split('\n').filter(line=>line.startsWith('| ') && line.includes('`node '))
  assert.deepEqual(rows,commands.map(([id,name])=>`| ${id} | \`node ${name}\` | 0 |`),'Receipt incomplete or failed')
  console.log(`Receipt matches ${ids.length} goals and ${commands.length} commands; no tests rerun.`)
  process.exit(0)
}
assert(args.length===0 || (args.length===1 && args[0]==='--record'),'Use --record, --check <name> or no arguments')
const start = new Date().toISOString()
const rows=[]
for (const [id,name] of commands) {
  console.log(`[${id}] node ${name}`)
  const result=spawnSync(process.execPath,name.split(' '),{cwd:root,stdio:'inherit',timeout:90000,windowsHide:true})
  rows.push(`| ${id} | \`node ${name}\` | ${result.status ?? '未正常退出'} |`)
  if(result.error || result.status!==0) break
}
const unchanged=fingerprint()===digest
const pass=unchanged && rows.length===commands.length && rows.every(r=>r.endsWith(' | 0 |'))
if (args[0]==='--record') {
  const file=`docs/evidence/run-${start.replace(/[:.]/g,'-')}.md`
  mkdirSync(join(root,'docs/evidence'),{recursive:true})
  writeFileSync(join(root,file),[
    '# 投资助手离线验收凭证','',`- UTC：${start} → ${new Date().toISOString()}`,
    `- 环境：Node ${process.version} / ${process.platform} ${process.arch}`,
    `- 结果：${pass?'通过':'未通过'}；已执行 ${rows.length}/${commands.length} 条命令；检查期间内容${unchanged?'未变化':'已变化，作废'}。`,
    `- SHA256: ${digest}`,
    '- 摘要范围：入口、构建产物、清单、默认补丁、README、设计目标，以及 lib/ui/locale/scripts/test 内 JS、MJS、CS、JSON、YML；按路径排序，换行统一为 LF。',
    '- 仓库根目录运行 `node scripts/verify-investment.mjs` 复验。退出码 0 为该命令通过，未列出的命令不计作通过。',
    '- 仅含本仓库非可视检查；不验证真实模型、登录页面、实际券商或收益。摘要用于匹配代码，不是签名。','',
    '| 目标 | 复验命令 | 退出码 |','|---|---|---|',...rows,'',
  ].join('\n'),{flag:'wx'})
  console.log(file)
}
console.log(`${pass?'PASS':'FAIL'} ${rows.length}/${commands.length} commands, ${ids.length} design IDs, SHA256 ${digest}`)
if (!pass) process.exitCode=1
