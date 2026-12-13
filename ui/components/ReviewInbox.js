// Request counts are operator-only, read on demand. No request IDs or trading authority enter the dashboard.
define('components/ReviewInbox', ['core/locale'], ({t}) => {
  async function readCounts(p, pipeline) {
    const {data, operator} = p
    const checks = []
    const add = (topic,title,get,rows='pending',filter=()=>true) => checks.push(async () => {
      try {
        const result = await get()
        if (!Array.isArray(result?.[rows]) || (topic === 'research' && (result.mode !== data.mode || result.pipeline !== pipeline))) throw new Error('scope')
        return {topic,title,count:result[rows].filter(filter).length,more:result.more === true}
      } catch { return {topic,title,count:null} }
    })
    if (data.mode === 'broker-paper' && data.agentPaperPairingAvailable) {
      add('pairing',t('panel.desk.pairs','配对申请 · 全部'),()=>operator.onAgentPaperPairing('agent-paper-pairing-list'))
      if (data.brokerPaperPipelines?.some(row => row.id === pipeline)) {
        add('pairing',t('panel.desk.single','逐笔操作'),()=>operator.onAgentPaperPairing('agent-paper-request-list'),'pending',row=>row.pipelineId===pipeline)
        add('pairing',t('panel.desk.management','管理申请'),()=>operator.onAgentPaperPairing('agent-paper-management-list',{pipeline}),'pending',row=>row.pipelineId===pipeline)
      }
    }
    if (pipeline && data.researchDraftPipelines?.includes(pipeline)) add('research',t('panel.research.pendingCount', '待审草稿'),()=>operator.onResearchDraftAction('research-draft-list',data.mode,pipeline),'drafts')
    if (data.mode !== 'live' && (data.teamPaperOperator || data.modeOptions?.some(x=>x.mode==='live' && x.code==='PAPER_ONLY'))) add('knowledge',t('panel.desk.rules','共享知识 · 全部'),()=>operator.onKnowledgeAction('knowledge-shared-inbox'))
    return Promise.all(checks.map(read => read()))
  }
  function ReviewInbox({p}) {
    const {data} = p
    const ids = [...new Set([...(data.researchDraftPipelines||[]), ...(data.agentPaperPairingAvailable ? data.brokerPaperPipelines.map(x=>x.id) : [])])]
    const [chosen,set] = React.useState('')
    const [result,show] = React.useState(null)
    const id = ids.includes(chosen) ? chosen : ids[0] || ''
    const signature = JSON.stringify([data.mode,id,ids,!!data.agentPaperPairingAvailable])
    const current = result?.key === signature ? result : null
    if (data.mode==='live' || p.stale) return null
    return h('section',{className:'lbw-box'},h('h2',null,t('panel.desk.private','需要本人查看的申请')),
      h('p',null,t('panel.desk.privateHint','选择计划，读取当前待办。只查看，不授权、不触发任务。')),
      h('div',{className:'lbw-actions'},ids.length ? h('select',{className:'lbt-sel',value:id,disabled:current?.busy,'aria-label':t('panel.operator.plan','选择要管理授权的计划'),onChange:e=>{set(e.target.value);show(null)}},...ids.map(key=>h('option',{key,value:key},[data.pipelines?.find(x=>x.id===key)?.name,key].filter(Boolean).join(' · ')))) : null,
        h('button',{type:'button',className:'lbw-btn',disabled:current?.busy,onClick:async()=>{
          show({key:signature,busy:true})
          const rows = await readCounts(p,id)
          show({key:signature,rows,time:new Date().toLocaleTimeString()})
        }},current?.busy?t('panel.advanced.loading','正在读取…'):t('panel.desk.read','读取申请和草稿'))),
      current?.rows ? h('div',{'aria-live':'polite'},h('small',null,current.time,' · ',t('panel.desk.snapshot','本次读取结果，进入详情后请重新核对。')),
        !current.rows.length ? h('p',null,t('panel.home.unavailable','当前账户未开放此功能。')) : null,
        ...current.rows.map(row=>h('button',{type:'button',key:row.title,className:'lbw-row',onClick:()=>p.onOpen(row.topic,null,false,id)},h('span',null,row.title),row.count==null?t('panel.desk.unread','未能读取'):row.count+(row.more?'+':''),row.topic==='research'?' · '+t('panel.research.historyLink', '查看研究复盘'):null,' ›'))) : null)
  }
  return {ReviewInbox,readCounts}
})
