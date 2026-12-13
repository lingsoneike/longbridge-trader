// Read the existing timer only. Never open a draft database, arm a slot,
// look up credentials or expose a worker's output to the caller.
function scheduleFor(timer, configured, pipeline, mode) {
  if (!timer) return { state: configured ? 'invalid' : 'absent' }
  const status = timer.status(pipeline, mode)
  if (!status) return { state: 'absent' }
  const { state, slotMs, code } = status
  if (!Number.isSafeInteger(slotMs) || slotMs < 0 || slotMs > 8640000000000000) return { state: 'unknown' }
  const slot = { slotMs }
  switch (state) {
    case 'armed': case 'dispatching': case 'claiming': case 'draft-recorded': case 'stale': case 'duplicate':
      return { ...slot, state }
    case 'credential-changed': case 'credential-unavailable': return { ...slot, state:'credential' }
    case 'worker-unavailable': case 'setup-failed': case 'runtime-invalid': return { ...slot, state:'unavailable' }
    case 'cancelled': case 'mode-mismatch': return { ...slot, state:'stopped' }
    case 'denied': return { ...slot, state: code === 'RESEARCH_CREDENTIAL_UNAVAILABLE' ? 'credential' :
      code === 'RESEARCH_STOPPED' ? 'stopped' : 'denied' }
    default: return { ...slot, state:'unknown' }
  }
}

export function teamActivity({ mode, locked, roster, timer, configured, pilotState, manualHost }) {
  if (!locked || !['paper','broker-paper'].includes(mode)) return null
  const rows = roster().map(({ id, symbols }) => {
    const row = { pipeline:id, hasSymbols:Boolean(symbols?.length), schedule:{ state:'unknown' } }
    try { row.schedule = scheduleFor(timer, configured, id, mode) } catch { /* no untrusted error text */ }
    if (mode === 'paper') {
      try { row.pilot = pilotState(id) } catch { row.pilot = 'unknown' }
    }
    return row
  })
  return { mode, manualHost:Boolean(manualHost), rows }
}

export function describeTeamActivity({ mode, manualHost, rows }) {
  const schedule = { absent:'本模式未安排', invalid:'计划配置无效', armed:'等待触发', claiming:'正在领取', dispatching:'正在处理',
    'draft-recorded':'已记录草稿', stale:'已错过，不补跑', duplicate:'已领取，不重复运行', credential:'研究凭证不可用',
    unavailable:'研究服务未就绪', stopped:'已停止', denied:'未通过校验' }
  const pilot = { absent:'未登记', running:'轮次已开启', blocked:'需核对', registered:'已登记，未开启轮次' }
  return [`${mode} · 已启用团队 ${rows.length} 个。手动协作环境${manualHost ? '已接入' : '不可用'}。定时研究仅运行一次，不下单。`,
    ...rows.map(row => [row.pipeline, !row.hasSymbols && '缺少研究标的', '定时研究：' + (schedule[row.schedule.state] || '未核实'),
      row.schedule.slotMs != null && new Date(row.schedule.slotMs).toISOString(),
      mode === 'paper' && '本地试点：' + (pilot[row.pilot] || '未核实')].filter(Boolean).join(' · ')),
    '启动试点不等于启动研究。结果未核实时只核对记录，不重复触发。'].join('\n')
}
