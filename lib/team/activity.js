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
    case 'operator-stopped': case 'cancelled': case 'mode-mismatch': return { ...slot, state:'stopped' }
    case 'stop-unconfirmed': return { ...slot, state:'denied', reason:'stop-unconfirmed' }
    case 'denied': {
      if (code === 'RESEARCH_CREDENTIAL_UNAVAILABLE') return { ...slot, state:'credential' }
      if (code === 'RESEARCH_STOPPED') return { ...slot, state:'stopped' }
      if (code === 'RESEARCH_RELEASE_UNAVAILABLE') return { ...slot, state:'denied', reason:'release' }
      const reason = code === 'RESEARCH_TAPE_UNAVAILABLE' ? 'tape' : code === 'RESEARCH_DEADLINE' ? 'deadline' :
        ['RESEARCH_SCOPE_CHANGED','RESEARCH_SCOPE_UNAVAILABLE','RESEARCH_SOURCE_UNAVAILABLE'].includes(code) ? 'scope' : 'unverified'
      return { ...slot, state:'denied', reason }
    }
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

// Describe only the last known state. A slot is not proof of a credential,
// a model invocation, market freshness or permission to trade.
const guidance = new Map([
  ['absent', '本计划在当前模式没有研究任务。若只想人工核验，无需启动；如需研究，先由本人指定模型、数据范围和时间。'],
  ['invalid', '研究计划配置无效，请先核对模式、计划编号和执行时间。'],
  ['credential', '专用研究凭证不可用或已变化。请本人在受信设置中核对，不要把密钥发到聊天。'],
  ['unavailable', '研究服务未就绪，请核对隔离组件和运行配置。'],
  ['armed', '只是在等待执行时间，还不能证明模型已调用。'],
  ['claiming', '正在领取一次性任务，尚未确认开始研究。'],
  ['dispatching', '正在处理研究任务，等待复核结果，不要重复触发。'],
  ['draft-recorded', '已生成研究草稿，请以审核记录为准；草稿不等于交易授权。'],
  ['stopped', '本进程不会自动恢复该研究。请核对原任务记录；模拟试点和委托另行管理。'],
  ['stop-unconfirmed', '未能确认停止记录。重启前请本人核对原任务配置和记录，不要重复触发。'],
  ['stale', '已错过执行时间，不补跑。'],
  ['duplicate', '该任务时段已有领取记录，不能据此确认执行团队、模型调用或研究结果。请核对原任务记录，不重复执行。'],
  ['tape', '逐笔成交不满足研究要求。请查看该计划的成交时间与类型，不补跑本次任务。'],
  ['release', '无法核实隔离研究程序。请先核对版本和上次运行是否已结束，无需提供密钥，不自动重试。'],
  ['scope', '团队、模式或知识范围未通过核对，请检查对应计划的变更记录。'],
  ['deadline', '研究超过时限，迟到结果无效。请核对原任务记录，不自动重试。'],
  ['unverified', '结果尚未核实。请核对原任务记录，不重复触发。'],
])

function diagnosis(row) {
  const { state, reason } = row.schedule
  const detail = state === 'denied' && ['scope','tape','deadline','release','stop-unconfirmed'].includes(reason) ? reason :
    state !== 'denied' && guidance.has(state) ? state : 'unverified'
  return { code:detail, explanation:guidance.get(detail), orderAuthority:false }
}

export function inspectTeamActivity(data, pipeline) {
  if (typeof pipeline !== 'string' || !/^PL\d{6,32}$/u.test(pipeline)) throw new Error('请指定已启用的团队计划编号。')
  const rows = data.rows.filter(row => row.pipeline === pipeline)
  if (rows.length !== 1) throw new Error('当前模拟模式下无法核实该团队计划。')
  return { mode:data.mode, manualHost:data.manualHost, rows, diagnosis:diagnosis(rows[0]) }
}

export function describeTeamActivity({ mode, manualHost, rows, diagnosis: scoped }) {
  const schedule = { absent:'本模式未安排', invalid:'计划配置无效', armed:'等待触发', claiming:'正在领取', dispatching:'正在处理',
    'draft-recorded':'已记录草稿', stale:'已错过，不补跑', duplicate:'已领取，不重复运行', credential:'研究凭证不可用',
    unavailable:'研究服务未就绪', stopped:'已停止', denied:'未通过校验' }
  const pilot = { absent:'未登记', running:'轮次已开启', blocked:'需核对', registered:'已登记，未开启轮次' }
  const selection = scoped ? '仅查看指定团队' : `已启用团队 ${rows.length} 个`
  return [`${mode} · ${selection}。手动协作环境${manualHost ? '已接入' : '不可用'}。定时研究仅运行一次，不下单。`,
    ...rows.map(row => [row.pipeline, !row.hasSymbols && '缺少研究标的', '定时研究：' + (schedule[row.schedule.state] || '未核实'),
      row.schedule.slotMs != null && new Date(row.schedule.slotMs).toISOString(),
      mode === 'paper' && '本地试点：' + (pilot[row.pilot] || '未核实'), diagnosis(row).explanation].filter(Boolean).join(' · ')),
    '启动试点不等于启动研究。结果未核实时只核对记录，不重复触发。'].join('\n')
}
