// TradePage — 面板外壳：状态、轮询、请求、视图切换都在这。
// 真正的排版在 views/** 与 layout/** 里；这里只负责「数据从哪来、按钮点了做什么」。
// 注意：useState 的声明顺序被 test/panel.mjs 依赖，动顺序前先看测试。
define('pages/TradePage', [
  'core/locale',
  'core/format',
  'core/constants',
  'core/api',
  'components/primitives',
  'components/table',
  'components/ModeSwitch',
  'components/dialogs',
  'components/PipelineCreateModal',
  'components/PipelineDetailModal',
  'components/CrewDetailModal',
  'components/styles',
  'layout/topbar',
  'layout/banners',
  'layout/tabs',
  'layout/footer',
  'views/overview',
  'pages/SettingsPage',
  'pages/PipelinesManage',
  'pages/CrewsManage',
  'pages/WorkspacePage',
  'components/KnowledgeWorkspace',
  'pages/Home',
  'pages/Workbench',
], (locale, format, constants, apiModule, primitives, table, modeSwitch, dialogs, createModal, detailModal, crewDetailModal, styles, topbar, banners, tabs, footer, overview, settingsPage, pipelinesManage, crewsManage, workspacePage, knowledge, home, desk) => {
  const { t, EN_PANEL } = locale
  const { money, num, percent, pct, parseSymbols, timeText, dailyQuota, driftRatio, pnlTone } = format
  const { POLL_MS, VIEWS, POOL_LABEL, STATUS_LABEL, STATUS_TONE, TICKET_ORDER, GUARD_LABEL, CREW_ROLE_LABEL, TEAM_DRAFT_PREVIEW, TEAM_DRAFT_SAVE, canDraftPilot, canOperateBrokerPaper } = constants
  const operatorHeaders = { 'content-type': 'application/json', 'x-longbridge-operator': '1' }
  const operatorPilotActions = new Set([TEAM_DRAFT_PREVIEW, TEAM_DRAFT_SAVE, 'team-pilot-activate', 'team-pilot-pause', 'team-cycle-start', 'team-cycle-resume', 'team-cycle-heartbeat', 'team-cycle-finish'])
  const brokerPaperConfirm = {
    'broker-paper-propose': 'PROPOSE_BROKER_PAPER',
    'broker-paper-review': 'REVIEW_BROKER_PAPER',
    'broker-paper-preflight': 'CHECK_BROKER_PAPER',
    'broker-paper-execute': 'EXECUTE_BROKER_PAPER',
  }
  const brokerPaperTicketState = { 'broker-paper-review': 'proposed', 'broker-paper-preflight': 'approved', 'broker-paper-execute': 'approved' }
  const newBrokerPaperRequestId = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
  const { api } = apiModule
  const { Card, Field, Empty, Stat, Meter } = primitives
  const { Table } = table
  const { ModeSwitch, modeChoices } = modeSwitch
  const { ConfirmLive, DeleteConfirm, ClosePositionConfirm } = dialogs
  const { PipelineCreateModal } = createModal
  const { PipelineDetailModal } = detailModal
  const { CrewDetailModal } = crewDetailModal
  const { Style } = styles
  const { TopBar } = topbar
  const { StatusBanners, EnvLine } = banners
  const { ViewTabs, ViewPanel } = tabs
  const { Footer } = footer
  const { OverviewView } = overview
  const { SettingsPage } = settingsPage
  const { PipelinesManage } = pipelinesManage
  const { CrewsManage } = crewsManage
  const { WorkspacePage } = workspacePage
  function TradePage({ layout, workspace }) {
    const [state, setState] = React.useState({ loading: true, data: null, error: null })
    const [modeBusy, setModeBusy] = React.useState(false)
    const [confirmOpen, setConfirmOpen] = React.useState(false)
    const [confirmError, setConfirmError] = React.useState(null)
    const [pipelineDialog, setPipelineDialog] = React.useState(null)
    const [pipelineBusy, setPipelineBusy] = React.useState(false)
    const [pipelineError, setPipelineError] = React.useState(null)
    const [pipelineDetail, setPipelineDetail] = React.useState(null)
    const [crewBrief, setCrewBrief] = React.useState(null)
    const [teamContext, setTeamContext] = React.useState(null)
    const [teamReport, setTeamReport] = React.useState(null)
    const [autoRefresh, setAutoRefresh] = React.useState(true)
    const [view, navigate] = React.useState('home')
    const [limitsBusy, setLimitsBusy] = React.useState(false)
    const [removeTarget, setRemoveTarget] = React.useState(null)
    const [removeBusy, setRemoveBusy] = React.useState(false)
    const [removeError, setRemoveError] = React.useState(null)
    const [crewDetail, setCrewDetail] = React.useState(null)
    const [crewDetailBusy, setCrewDetailBusy] = React.useState(false)
    const [closeTarget, setCloseTarget] = React.useState(null)
    const [closeBusy, setCloseBusy] = React.useState(false)
    const [closeError, setCloseError] = React.useState(null)
    const [poolBusy, setPoolBusy] = React.useState(false)
    const [poolError, setPoolError] = React.useState(null)
    const alive = React.useRef(true)
    const loadSeq = React.useRef(0)
    const snapshotPending = React.useRef(false)
    const detailSeq = React.useRef(0)
    const crewSeq = React.useRef(0)
    const [cancelling, setCancelling] = React.useState(null)
    const [workspacePipeline, setWorkspacePipeline] = React.useState('')
    const [orderError, setOrderError] = React.useState(null)
    const [pilotBusy, setPilotBusy] = React.useState(false)
    const [pilotError, setPilotError] = React.useState(null)
    const [modeError, setModeError] = React.useState(null)
    const [teamDraftReport, setTeamDraftReport] = React.useState(null)
    const [brokerPaperBusy, setBrokerPaperBusy] = React.useState(false)
    const brokerPaperPending = React.useRef(false)
    const researchPending = React.useRef(false)
    const [researchBusy, setResearchBusy] = React.useState(false)
    const [researchReceipt, setResearchReceipt] = React.useState(null)
    const trialFlight = React.useRef(false)
    const [trialBusy, setTrialBusy] = React.useState(false)
    const [trialReceipt, setTrialReceipt] = React.useState(null)
    const brokerPaperRequestIds = React.useRef(new Map())
    const collaborationStarts = React.useRef(new Set())
    const modeTransition = React.useRef({ pending: false, generation: 0 })
    const currentSnapshot = React.useRef(state.data)
    const modeGeneration = modeTransition.current.generation
    const [section, setSection] = React.useState('desk')
    const [goal, saveGoal] = React.useState(null)
    const titleRef = React.useRef(null)
    const [focus, setFocus] = React.useState(null)
    const [handled, setHandled] = React.useState(null)
    const topic = focus && focus.mode === state.data?.mode ? focus.topic : null
    const setView = next => { setFocus(null); navigate(next) }
    React.useEffect(() => {
      if (topic || view !== 'home') titleRef.current?.focus()
    }, [topic, view === 'home'])
    const openFromHome = (target, id, viaMenu, pipeline, ticketId) => {
      if (trialFlight.current) return
      if (target === 'more') return setView('trade')
      const latest = currentSnapshot.current
      if (!latest || latest.mode !== state.data?.mode) return
      if (id) {
        const request = home.requestFor(latest)
        if (request?.id !== id || request.topic !== target) return load()
        setHandled(id)
      }
      const next = home.destination(target)
      if (!next) return
      setFocus({ topic: target, mode: latest.mode, ticketId, pipeline })
      setWorkspacePipeline(pipeline || '')
      navigate(next)
    }
    React.useEffect(() => {
      if (focus && !topic) setView('home')
    }, [focus, topic])

    React.useEffect(() => {
      alive.current = true
      return () => { alive.current = false }
    }, [])

    const load = React.useCallback(async (quiet, scoped = false) => {
      // Only the newest snapshot may paint. A slow poll from before a mode
      // switch must not overwrite the fresh state with a stale one.
      const seq = ++loadSeq.current
      snapshotPending.current = true
      if (!quiet) setState((prev) => ({ ...prev, loading: true }))
      try {
        const data = await api('/snapshot')
        if (!Array.isArray(data?.account?.cash) || !Array.isArray(data.account.positions)) throw new Error('Invalid account snapshot')
        if (alive.current && seq === loadSeq.current) {
          if (data.mode !== 'paper' || !data.paperTrialAvailable) setTrialReceipt(null)
          currentSnapshot.current = data
          setState({ loading: false, data, error: null })
        }
      } catch (error) {
        if (alive.current && seq === loadSeq.current) {
          const reason = home.loadError(error)
          setState((prev) => ({ ...prev, loading: false, error: scoped ? prev.error : reason }))
        }
        if (scoped) throw error
      } finally {
        if (seq === loadSeq.current) snapshotPending.current = false
      }
    }, [])

    const refreshCollaboration = React.useCallback(() => load(true, true), [load])

    const loadDetail = React.useCallback(async (id, quiet = false) => {
      const seq = ++detailSeq.current
      if (!quiet) setPipelineDetail({ loading: true, data: null, error: null })
      try {
        const data = await api('/action', {
          method: 'POST',
          body: JSON.stringify({ action: 'pipeline-detail', pipeline: id }),
        })
        if (alive.current && seq === detailSeq.current) setPipelineDetail({ loading: false, data, error: null })
      } catch (error) {
        // 静默刷新失败时保留上一次的数据，不要把人正在看的详情清空。
        if (alive.current && seq === detailSeq.current && !quiet) setPipelineDetail({ loading: false, data: null, error: error.message })
      }
    }, [])

    const openPipeline = (id) => {
      setPipelineError(null)
      setCrewBrief(null)
      setPipelineDialog({ kind: 'detail', id })
      loadDetail(id)
    }

    const openCreatePipeline = () => {
      setPipelineError(null)
      setPipelineDetail(null)
      setPipelineDialog({ kind: 'create' })
    }

    const closePipelineDialog = () => {
      if (pipelineBusy) return
      setPipelineDialog(null)
      setPipelineError(null)
    }

    const createPipeline = async (payload) => {
      setPipelineBusy(true)
      setPipelineError(null)
      try {
        const created = await api('/action', {
          method: 'POST',
          body: JSON.stringify({ action: 'pipeline-create', pipeline: payload }),
        })
        await load(true)
        setPipelineDialog({ kind: 'detail', id: created.pipeline.id })
        await loadDetail(created.pipeline.id)
      } catch (error) {
        setPipelineError(error.message)
      } finally {
        if (alive.current) setPipelineBusy(false)
      }
    }

    const togglePipeline = async (id, enabled) => {
      setPipelineBusy(true)
      setPipelineError(null)
      try {
        await api('/action', {
          method: 'POST',
          body: JSON.stringify({ action: 'pipeline-toggle', pipeline: id, enabled }),
        })
        await load(true)
        await loadDetail(id)
      } catch (error) {
        setPipelineError(error.message)
      } finally {
        if (alive.current) setPipelineBusy(false)
      }
    }

    const savePipelineCaps = async (id, caps) => {
      // The detail panel can be switched while an update request is in flight.
      if (pipelineDialog?.kind === 'detail'
        && (pipelineDialog.id !== id || pipelineDetail?.data?.pipeline?.id !== id)) {
        setPipelineError('详情已切换，请重试')
        return
      }
      setPipelineBusy(true)
      setPipelineError(null)
      const seq = detailSeq.current
      try {
        const result = await api('/action', {
          method: 'POST',
          body: JSON.stringify({ action: 'pipeline-update', pipeline: id, confirm: 'UPDATE', patch: { caps } }),
        })
        await load(true)
        // A detail switch while the update was in flight must win over this reload.
        if (detailSeq.current === seq) await loadDetail(id)
        return result
      } catch (error) {
        setPipelineError(error.message)
        return { error: error.message }
      } finally {
        if (alive.current) setPipelineBusy(false)
      }
    }

    const savePipelineSymbols = async (id, text) => {
      if (pipelineDialog?.kind === 'detail'
        && (pipelineDialog.id !== id || pipelineDetail?.data?.pipeline?.id !== id)) {
        setPipelineError('详情已切换，请重试')
        return
      }
      setPipelineBusy(true)
      setPipelineError(null)
      const seq = detailSeq.current
      try {
        await api('/action', {
          method: 'POST',
          body: JSON.stringify({
            action: 'pipeline-update',
            pipeline: id,
            confirm: 'UPDATE',
            patch: { symbols: parseSymbols(text) },
          }),
        })
        await load(true)
        if (detailSeq.current === seq) await loadDetail(id)
      } catch (error) {
        setPipelineError(error.message)
      } finally {
        if (alive.current) setPipelineBusy(false)
      }
    }

    const currentAccount = () => !modeTransition.current.pending && modeGeneration === modeTransition.current.generation
      && state.data?.mode === currentSnapshot.current?.mode ? currentSnapshot.current : null

    const runResearchDraftAction = async (action, mode, pipeline, row, review) => {
      const stopping = action === 'research-slot-stop'
      const startedGeneration = modeTransition.current.generation
      const stillCurrent = () => {
        const current = currentAccount()
        return alive.current && startedGeneration === modeTransition.current.generation &&
          current?.mode === mode && current.researchDraftPipelines?.includes(pipeline)
      }
      if (!stillCurrent()) throw new Error('账户模式或管线资格已变化，请刷新。')
      if (researchPending.current) throw new Error('上一项草稿操作尚未结束。')
      researchPending.current = action
      setResearchBusy(action)
      setResearchReceipt(old => old?.mode === mode && old.pipeline === pipeline ? null : old)
      try {
        const extra = stopping ? { slotMs:row.slotMs, stopRef:row.stopRef, confirm:'STOP_RESEARCH_SLOT' }
          : action === 'research-draft-review' ? { runId: row.runId, review, confirm: 'REVIEW_RESEARCH_DRAFT' } : {}
        const result = await api('/action', { method: 'POST', headers: operatorHeaders,
          body: JSON.stringify({ action, mode, pipeline, ...extra }) })
        if (!stillCurrent()) throw new Error('账户模式或管线资格已变化，请刷新。')
        if (stopping) {
          if (result?.mode !== mode || result.pipeline !== pipeline || result.slotMs !== row.slotMs || result.status !== 'operator-stopped') {
            throw new Error('返回状态不匹配。')
          }
          setResearchReceipt({mode,pipeline,text:[pipeline,new Date(row.slotMs).toLocaleString(),t('panel.research.halted','本人已停止本次研究。重启后也不会补跑。')].join(' · ')})
          void load(true)
        } else if (row) {
          if (result?.runId !== row.runId || result.status !== (review === 'acknowledge' ? 'acknowledged' : 'dismissed')) {
            throw new Error('返回状态不匹配。')
          }
          setResearchReceipt({ mode, pipeline, text: `已${review === 'acknowledge' ? '阅' : '忽略'} ${row.symbol} 的草稿。未创建交易提案。` })
        }
        return result
      } catch (error) {
        if (row && stillCurrent()) setResearchReceipt({ mode, pipeline, error: true,
          text: stopping ? t('panel.research.stopUnknown','停止结果未确认。请重新读取定时计划，重启前核对原任务，不要直接重试。')
            : '未能确认审核结果。请重新读取待审草稿并核对，不要直接重复操作。' })
        throw error
      } finally {
        researchPending.current = false
        if (alive.current) setResearchBusy(false)
      }
    }

    const startCollaboration = async (pipeline) => {
      const current = currentAccount()
      const entries = current?.teamCollaboration || {}
      const collaboration = Object.hasOwn(entries, pipeline) ? entries[pipeline] : null
      if (collaboration?.available !== true || collaboration.run?.state === 'running' || collaborationStarts.current.has(pipeline)) {
        throw new Error('该管线的协作状态已变化，请刷新后重新确认。')
      }
      collaborationStarts.current.add(pipeline)
      try {
        await api('/action', {
          method: 'POST',
          headers: operatorHeaders,
          body: JSON.stringify({ action: 'team-collaboration-start', pipeline, mode: current.mode, confirm: 'START_READONLY_COLLABORATION' }),
        })
        try {
          await refreshCollaboration()
          return {}
        } catch (error) {
          return { refreshError: error.message }
        }
      } finally {
        collaborationStarts.current.delete(pipeline)
      }
    }

    const cancelOrder = async (orderId) => {
      const current = currentAccount()
      const mode = current?.mode
      if (!mode || state.error || desk.uncertain(current) || modeBusy || brokerPaperPending.current || cancelling !== null || (mode === 'live' && !current.channels.credentials)
        || (mode === 'broker-paper' && current.brokerPaperReadOnly)) return
      const brokerOperator = canOperateBrokerPaper(current)
      if (brokerOperator !== canOperateBrokerPaper(state.data)) return
      if (brokerOperator) {
        const row = current.orders?.rows?.find(item => item.id === orderId && item.ours && item.cancelable)
        if (!row || !window.confirm(`撤销长桥模拟委托 ${orderId}（${row.symbol}）？仅影响长桥模拟账户。`)) return
        brokerPaperPending.current = true
      }
      setCancelling(orderId)
      setOrderError(null)
      try {
        await api('/action', {
          method: 'POST',
          ...(brokerOperator ? { headers: operatorHeaders } : {}),
          body: JSON.stringify({ action: 'order-cancel', orderId, ...(brokerOperator ? { confirm: 'CANCEL_BROKER_PAPER' } : {}) }),
        })
        await load(true)
      } catch (error) {
        if (alive.current) setOrderError({ mode, message: error.message })
      } finally {
        if (brokerOperator) brokerPaperPending.current = false
        if (alive.current) setCancelling(null)
      }
    }

    const replaceBrokerPaperOrder = async (order, price) => {
      const current = currentAccount()
      const row = current?.orders?.rows?.find(item => item.id === order.id && item.replaceable === true && item.price === order.price && item.symbol === order.symbol && item.side === order.side)
      if (!canOperateBrokerPaper(current) || !row || brokerPaperPending.current || cancelling !== null) throw new Error('委托状态已变化，请重新查看委托。')
      if (!Number.isFinite(price) || price <= 0 || (row.side === 'Sell' ? price <= row.price : price >= row.price)) throw new Error('只能将未成交限价单改为更保守的价格。')
      brokerPaperPending.current = true
      setBrokerPaperBusy(true)
      try {
        return await api('/action', {method:'POST',headers:operatorHeaders,body:JSON.stringify({action:'broker-paper-order-replace',orderId:row.id,price,confirm:'REPLACE_BROKER_PAPER'})})
      } finally {
        try { await load(true) }
        finally {
          brokerPaperPending.current = false
          if (alive.current) setBrokerPaperBusy(false)
        }
      }
    }

    const runBrokerPaperAction = async (action, body) => {
      const current = currentAccount()
      if ((state.error || desk.uncertain(current || {})) && action !== 'broker-paper-preflight') return null
      const local = action.startsWith('local-paper-')
      const localConfirm = { 'local-paper-propose':'PROPOSE_LOCAL_PAPER', 'local-paper-review':'REVIEW_LOCAL_PAPER', 'local-paper-execute':'EXECUTE_LOCAL_PAPER' }
      const confirm = local ? localConfirm[action] : brokerPaperConfirm[action]
      if (!(local ? current?.mode === 'paper' && current.localPaperOperator === true : canOperateBrokerPaper(current)) || brokerPaperPending.current || cancelling !== null || !confirm) return null
      const propose = action.endsWith('-propose')
      const list = local ? current.localPaperOperatorPipelines : current.brokerPaperPipelines
      const tickets = local ? current.localPaperOperatorTickets : current.brokerPaperOperatorTickets
      const eligible = propose
        ? list?.some(row => row.id === body.pipeline && row.symbols?.includes(body.symbol))
        : tickets?.some(row => row.id === body.ticketId && row.status === (local ? action === 'local-paper-review' ? 'proposed' : 'approved' : brokerPaperTicketState[action]) &&
          (!local || row.pipeline === body.pipeline) && (action !== 'broker-paper-preflight' || (row.preflightAvailable === true && row.pipeline === body.pipeline)))
      if (!eligible) throw new Error('管线、标的或票据状态已变化，请刷新后重新确认。')

      brokerPaperPending.current = true
      setBrokerPaperBusy(true)
      try {
        // Keep the same id for an unacknowledged proposal, even if the user leaves this tab.
        let clientRequestId
        const fingerprint = propose ? JSON.stringify([action, body]) : null
        if (propose) {
          const ids = brokerPaperRequestIds.current
          clientRequestId = ids.get(fingerprint) || newBrokerPaperRequestId()
          ids.set(fingerprint, clientRequestId)
        }
        const result = await api('/action', {
          method: 'POST',
          headers: operatorHeaders,
          body: JSON.stringify({ action, ...body, ...(propose ? { clientRequestId } : {}), confirm }),
        })
        if (propose && result?.ticketId) brokerPaperRequestIds.current.delete(fingerprint)
        if (action !== 'broker-paper-preflight') await load(true)
        return result
      } catch (error) {
        // An interrupted write may already have reached the server. Never auto-retry.
        if (action !== 'broker-paper-preflight') await load(true)
        throw error
      } finally {
        brokerPaperPending.current = false
        if (alive.current) setBrokerPaperBusy(false)
      }
    }

    const askClosePosition = (row) => {
      if (state.data?.mode !== 'paper' || modeBusy) return
      setCloseError(null)
      setCloseTarget({ symbol: row.symbol, quantity: row.quantity })
    }

    const confirmClosePosition = async (target) => {
      if (state.data?.mode !== 'paper' || modeBusy || closeBusy) return
      setCloseBusy(true)
      setCloseError(null)
      try {
        await api('/action', {
          method: 'POST',
          body: JSON.stringify({ action: 'position-close', symbol: target.symbol, confirm: `CLOSE ${target.symbol}` }),
        })
        setCloseTarget(null)
        await load(true)
      } catch (error) {
        setCloseError(error.message)
      } finally {
        if (alive.current) setCloseBusy(false)
      }
    }

    const allocatePools = async (payload) => {
      setPoolBusy(true)
      setPoolError(null)
      try {
        const result = await api('/action', {
          method: 'POST',
          body: JSON.stringify({ action: 'pool-allocate', ...payload }),
        })
        await load(true)
        return { ok: true, data: result }
      } catch (error) {
        setPoolError(error.message)
        return { ok: false, error: error.message }
      } finally {
        if (alive.current) setPoolBusy(false)
      }
    }

    const crewAction = async (name, body, id) => {
      setPipelineBusy(true)
      setPipelineError(null)
      try {
        const result = await api('/action', {
          method: 'POST',
          body: JSON.stringify({ action: name, ...body }),
        })
        if (result?.brief) setCrewBrief(result.brief)
        if (id) {
          await load(true)
          await loadDetail(id)
        }
        return result
      } catch (error) {
        setPipelineError(error.message)
        return null
      } finally {
        if (alive.current) setPipelineBusy(false)
      }
    }

    const runPilotAction = async (name, body) => {
      const paperAction = name.startsWith('team-paper-')
      if (paperAction && (!currentAccount() || state.error || desk.uncertain(currentAccount()))) return null
      const resumeAction = name === 'team-cycle-resume'
      const draftAction = name === TEAM_DRAFT_PREVIEW || name === TEAM_DRAFT_SAVE
      const operatorAction = paperAction || operatorPilotActions.has(name)
      if (state.data?.mode !== 'paper' || modeBusy || pilotBusy || (paperAction && !state.data.teamPaperOperator)
        || (resumeAction && state.data.teamPaperOperator !== true) || (draftAction && !canDraftPilot(state.data))) return null
      setPilotBusy(true)
      if (draftAction) setTeamDraftReport(null)
      else setPilotError(null)
      const draftReport = { pipeline: body.pipeline, action: name, request: body }
      try {
        const result = await api('/action', {
          method: 'POST',
          ...(operatorAction ? { headers: operatorHeaders } : {}),
          body: JSON.stringify({ action: name, ...body }),
        })
        if (name.startsWith('team-cycle-')) setTeamContext(name === 'team-cycle-finish' ? null : result?.context || null)
        if (name === 'team-pilot-pause') setTeamContext(null)
        if (name === 'team-learn-report' || name.startsWith('team-experiment-') || name.startsWith('team-recovery-') || paperAction) {
          setTeamReport({ pipeline: body.pipeline, fence: body.fence, action: name, result })
        }
        if (draftAction && alive.current) setTeamDraftReport({ ...draftReport, result })
        if (name === 'team-pilot-activate' && alive.current) setTeamDraftReport(previous => previous?.pipeline === body.pipeline ? null : previous)
        if (name !== TEAM_DRAFT_PREVIEW && (name === 'team-portfolio-approve' || name === 'team-recovery-apply' || paperAction || name.startsWith('team-cycle-') || name.startsWith('team-pilot-'))) {
          await load(true)
        }
        return result
      } catch (error) {
        if (paperAction || resumeAction) await load(true)
        if (alive.current) {
          if (draftAction) {
            const label = name === TEAM_DRAFT_PREVIEW ? '预览' : '保存'
            setTeamDraftReport({ ...draftReport, error: `${label}试点配置失败：${error.message}` })
          } else setPilotError(error.message)
        }
        return null
      } finally {
        if (alive.current) setPilotBusy(false)
      }
    }

    const openCrew = (pipelineId) => crewAction('crew-open', { pipeline: pipelineId }, pipelineId)

    // Rotating or closing a team token is destructive, so it goes through the
    // same typed confirmation as DELETE instead of firing on one click.
    const askRotateCrew = (crewId) => {
      const crew = (state.data?.crews || []).find((row) => row.id === crewId)
      setRemoveError(null)
      setRemoveTarget({
        kind: 'crew-rotate',
        id: crewId,
        title: t('panel.rotate.title', `轮换团队 ${crewId} 的凭证？`),
        hint: `旧凭证会立刻失效，正在运行的 subagent 下一次调用会拿到 CREW_REQUIRED；新凭证只出现在新的提示词里。${crew?.name ? `（「${crew.name}」）` : ''}`,
        phrase: 'ROTATE',
        confirmLabel: t('panel.rotate.action', '确认轮换'),
        busyLabel: t('panel.rotate.busy', '轮换中…'),
      })
    }

    const askCloseCrew = (crewId) => {
      const crew = (state.data?.crews || []).find((row) => row.id === crewId)
      setRemoveError(null)
      setRemoveTarget({
        kind: 'crew-close',
        id: crewId,
        title: t('panel.closeCrew.title', `关闭团队 ${crewId}？`),
        hint: `这条管线恢复成人工操作，团队凭证立刻失效；之后可以重新打开。${crew?.name ? `（「${crew.name}」）` : ''}`,
        phrase: 'CLOSE',
        confirmLabel: t('panel.closeCrew.action', '确认关闭'),
        busyLabel: t('panel.closeCrew.busy', '关闭中…'),
      })
    }
    // The detail dialog passes a pipeline id, the team table passes a crew id.
    const showCrewPrompt = (ref) => {
      const value = String(ref || '').trim().toUpperCase()
      const body = value.startsWith('PL') ? { pipeline: value } : { crew: ref }
      return crewAction('crew-prompt', body, null)
    }

    const askRemovePipeline = (row) => {
      setRemoveError(null)
      setRemoveTarget({
        kind: 'pipeline',
        id: row.id,
        title: `删除管线 ${row.id}？`,
        hint: `「${row.name}」会被删掉，额度与团队一起走：历史成交仍保留管线归属，但这条线上不能再下单。持仓/挂单必须先在别处清掉。`,
      })
    }

    const askRemoveCrew = (crew) => {
      setRemoveError(null)
      setRemoveTarget({
        kind: 'crew',
        id: crew.id,
        title: `删除团队 ${crew.id}？`,
        hint: `「${crew.name}」的凭证立刻失效，团队名额释放；这条管线恢复成由人直接操作。已经成交的单不受影响。`,
      })
    }

    const confirmRemove = async () => {
      if (!removeTarget) return
      setRemoveBusy(true)
      setRemoveError(null)
      try {
        const body = removeTarget.kind === 'pipeline'
          ? { action: 'pipeline-remove', pipeline: removeTarget.id, confirm: 'DELETE' }
          : removeTarget.kind === 'crew'
            ? { action: 'crew-remove', crew: removeTarget.id, confirm: 'DELETE' }
            : removeTarget.kind === 'crew-rotate'
              ? { action: 'crew-rotate', crew: removeTarget.id }
              : { action: 'crew-close', crew: removeTarget.id }
        await api('/action', {
          method: 'POST',
          body: JSON.stringify(body),
        })
        setRemoveTarget(null)
        await load(true)
        if (removeTarget.kind === 'pipeline' || removeTarget.kind === 'crew') {
          setPipelineDialog(null)
          setCrewBrief(null)
        } else if (pipelineDialog?.kind === 'detail') {
          await loadDetail(pipelineDialog.id)
        }
      } catch (error) {
        setRemoveError(error.message)
      } finally {
        if (alive.current) setRemoveBusy(false)
      }
    }

    const openCrewDetail = async (crewId) => {
      const seq = ++crewSeq.current
      setCrewDetail({ loading: true, data: null, error: null })
      setCrewDetailBusy(true)
      try {
        const data = await api('/action', {
          method: 'POST',
          body: JSON.stringify({ action: 'crew-detail', crew: crewId }),
        })
        if (alive.current && seq === crewSeq.current) setCrewDetail({ loading: false, data, error: null })
      } catch (error) {
        if (alive.current && seq === crewSeq.current) setCrewDetail({ loading: false, data: null, error: error.message })
      } finally {
        if (alive.current && seq === crewSeq.current) setCrewDetailBusy(false)
      }
    }

    const closeCrewDetail = () => {
      // Closing is always allowed: the sequence guard discards a late response.
      crewSeq.current += 1
      setCrewDetail(null)
      setCrewDetailBusy(false)
    }

    React.useEffect(() => {
      load(true)
      if (!autoRefresh) return undefined
      const timer = setInterval(() => {
        if (globalThis.document?.visibilityState === 'hidden') return
        // A 15s poll must not invalidate a pending 20s request on every tick.
        if (!snapshotPending.current) load(true)
        // 详情弹窗开着的时候也要跟着刷新，否则看的是打开那一刻的旧数字。
        if (pipelineDialog?.kind === 'detail') loadDetail(pipelineDialog.id, true)
      }, POLL_MS)
      return () => clearInterval(timer)
    }, [load, loadDetail, autoRefresh, pipelineDialog?.kind, pipelineDialog?.id])

    // Mark the cached observation stale even when automatic refresh is paused.
    // This timer only redraws; it never requests a fresh account or runs a task.
    const [, redrawWatch] = React.useState(0)
    const observedAt = state.data?.simulationWatch?.at
    React.useEffect(() => {
      if (!Number.isFinite(observedAt)) return
      const expire = () => redrawWatch(n => n + 1)
      const remaining = observedAt + 60001 - Date.now()
      const timer = remaining > 0 && remaining <= 60001 ? setTimeout(expire, remaining) : null
      globalThis.document?.addEventListener?.('visibilitychange', expire)
      return () => {
        if (timer !== null) clearTimeout(timer)
        globalThis.document?.removeEventListener?.('visibilitychange', expire)
      }
    }, [observedAt])

    // Esc closes whatever dialog is open (keyboard users should not need the mouse).
    const dialogOpen = Boolean(pipelineDialog || confirmOpen || removeTarget || crewDetail || closeTarget)
    React.useEffect(() => {
      if (!dialogOpen) return undefined
      const win = globalThis.window
      if (!win?.addEventListener) return undefined
      const onKey = (event) => {
        if (event.key !== 'Escape') return
        if (closeTarget) {
          if (!closeBusy) {
            setCloseTarget(null)
            setCloseError(null)
          }
          return
        }
        if (removeTarget) {
          if (!removeBusy) {
            setRemoveTarget(null)
            setRemoveError(null)
          }
          return
        }
        if (crewDetail) {
          crewSeq.current += 1
          setCrewDetail(null)
          setCrewDetailBusy(false)
          return
        }
        if (confirmOpen) {
          // Do not dismiss the confirm dialog while the mode request is in
          // flight; its error would land in an unmounted dialog.
          if (!modeBusy) setConfirmOpen(false)
          return
        }
        if (!pipelineBusy) {
          setPipelineDialog(null)
          setPipelineError(null)
        }
      }
      win.addEventListener('keydown', onKey)
      return () => win.removeEventListener('keydown', onKey)
    }, [dialogOpen, closeTarget, closeBusy, confirmOpen, modeBusy, pipelineBusy, removeTarget, removeBusy, crewDetail, crewDetailBusy])

    React.useEffect(() => {
      if (!dialogOpen) return undefined
      const body = globalThis.document?.body
      if (!body) return undefined
      const previous = body.style.overflow
      body.style.overflow = 'hidden'
      return () => { body.style.overflow = previous }
    }, [dialogOpen])

    const choices = modeChoices(state.data)
    const researchWrite = action => action === 'research-draft-review' || action === 'research-slot-stop'
    const reviewingResearch = researchWrite(researchBusy)
    const accountBusy = cancelling !== null || closeBusy || pilotBusy || limitsBusy || brokerPaperBusy || reviewingResearch
    const canSwitchMode = (next) => !trialFlight.current && !modeBusy && !modeTransition.current.pending && !brokerPaperPending.current && !accountBusy
      && !researchWrite(researchPending.current)
      && !!currentAccount() && next !== state.data.mode && choices.some(option => option.id === next && option.allowed)

    const switchMode = async (next, confirm) => {
      if (!canSwitchMode(next)) {
        if (next === 'live' && confirmOpen) setConfirmError(choices.find(option => option.id === next)?.reason || '当前无法切换到实盘。')
        return
      }
      modeTransition.current = { pending: true, generation: modeGeneration + 1 }
      setModeBusy(true)
      setModeError(null)
      setConfirmError(null)
      try {
        await api('/mode', { method: 'POST', body: JSON.stringify({ mode: next, confirm }) })
        setConfirmOpen(false)
        setCloseTarget(null)
        setOrderError(null)
        setPilotError(null)
        setTeamContext(null)
        setTeamReport(null)
        setTeamDraftReport(null)
        setResearchReceipt(null)
        setTrialReceipt(null)
        saveGoal(null)
        // A failed reload must not expose controls backed by the previous account.
        currentSnapshot.current = null
        setState({ loading: true, data: null, error: null })
        await load(true)
      } catch (error) {
        if (next === 'live') setConfirmError(error.message)
        else setModeError(error.message)
      } finally {
        modeTransition.current.pending = false
        if (alive.current) setModeBusy(false)
      }
    }

    const pick = (next) => {
      if (!canSwitchMode(next)) return
      if (next === 'live') {
        setModeError(null)
        setConfirmError(null)
        setConfirmOpen(true)
        return
      }
      return switchMode(next)
    }

    const resetPaperLimits = async () => {
      if (limitsBusy || modeBusy || state.data?.mode !== 'paper') return
      const ok = globalThis.confirm?.('重置插件模拟盘今日的单笔/每日/管线计数？只影响本地 paper 账本，不会动长桥模拟盘或实盘。')
      if (ok === false) return
      setLimitsBusy(true)
      try {
        await api('/action', { method: 'POST', body: JSON.stringify({ action: 'reset-paper-limits' }) })
        await load(true)
      } catch (error) {
        setState((prev) => ({ ...prev, error: error.message }))
      } finally {
        if (alive.current) setLimitsBusy(false)
      }
    }

    const data = state.data
    if (!data) {
      return h('div', { className: 'lbt-root lbh-shell' }, h(Style, null), h(home.Home, {
        loading: state.loading, reason: state.error, onRefresh: () => load(), onChat: () => layout.selectPanel(null),
      }))
    }

    const live = data.mode === 'live'
    const brokerPaper = data.mode === 'broker-paper'
    const brokerLike = live || brokerPaper
    const limits = data.limits || {}
    const settings = { ...limits, ...(data.settings || {}) }
    const quota = dailyQuota(limits)
    const cashRows = data.account.cash || []
    const marketTotals = data.account.totals || []
    const positionsCount = (data.account.positions || []).length
    const totalUnrealized = marketTotals.reduce((sum, row) => sum + (Number(row.unrealizedPnl) || 0), 0)
    const cashText = cashRows.length
      ? cashRows.map((row) => `${row.currency} ${num(row.amount ?? row.cash, 0)}`).join(' · ')
      : '—'
    const marketText = marketTotals.length
      ? marketTotals.map((row) => `${row.currency} ${num(row.marketValue, 0)}`).join(' · ')
      : '—'
    const quotaFull = quota.full
    const quotaHot = !quotaFull && quota.hot
    const driftRaw = Number(settings.maxPriceDriftPct)
    const drift = driftRatio(driftRaw)
    const perf = data.perf?.totals || data.performance?.totals || data.performance || {}
    const perfByCurrency = perf.byCurrency || data.perf?.byCurrency || data.performance?.byCurrency || null
    const perfMixed = perf.mixedCurrency === true || Boolean(perfByCurrency && Object.keys(perfByCurrency).length > 1)
    const accountByCurrency = Object.fromEntries(marketTotals.map((row) => [row.currency, row]))
    const quotaText = quota.rows
      .filter((row) => (row.limit > 0 && row.count >= row.limit) || (row.notionalLimit > 0 && row.notional >= row.notionalLimit))
      .map((row) => (row.limit > 0 && row.count >= row.limit
        ? `${row.currency} 上限 ${row.limit} 笔`
        : `${row.currency} 名义 ${num(row.notional, 0)}/${num(row.notionalLimit, 0)}`))
      .join(' · ')
    const pendingTickets = (data.tickets || []).filter(ticket => ['approved','proposed'].includes(ticket.status) && (ticket.expiresAt == null || ticket.expiresAt > Date.now()))
    const guardCount = (data.guard || []).length
    const restingCount = (data.resting || []).length

    const onTabKeyDown = (event) => {
      const current = VIEWS.findIndex(([id]) => id === view)
      let next = current
      if (event.key === 'ArrowRight') next = (current + 1) % VIEWS.length
      else if (event.key === 'ArrowLeft') next = (current - 1 + VIEWS.length) % VIEWS.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = VIEWS.length - 1
      else return
      event.preventDefault()
      const id = VIEWS[next][0]
      setView(id)
      const tab = globalThis.document?.getElementById(`lbt-tab-${id}`)
      if (tab?.focus) tab.focus()
    }

    const openWorkspace = (pipeline = '') => {
      setWorkspacePipeline(pipeline)
      setView('workspace')
      globalThis.document?.getElementById('lbt-tab-workspace')?.focus()
    }

    const overviewProps = {
      data, live, brokerPaper, brokerLike,
      quota, quotaFull, quotaHot, quotaText, settings, drift,
      perf, perfByCurrency, perfMixed, accountByCurrency,
      cashText, marketText, marketTotals, positionsCount, totalUnrealized,
      pendingTickets, restingCount, guardCount,
      onOpenPipeline: openPipeline,
      onCreatePipeline: openCreatePipeline,
    }
    const request = home.requestFor(data)
    const model = desk.project(data, { stale: Boolean(state.error), quotaFull, request: request?.id === handled ? null : request })
    const focusedId = topic && focus.ticketId
    const focusedTicket = focusedId && model.tickets.find(x => x.id === focusedId && x.topic === topic && x.pipeline === focus.pipeline)
    const blocked = Boolean(state.error || desk.uncertain(data))
    const onDraft = typeof workspace?.startSession === 'function' ? async options => {
      if (!currentAccount()) throw new Error('Account changed')
      await workspace.startSession(undefined, options)
      await layout.selectPanel(null)
    } : null
    const workspaceProps = {
      focusedId, focusedTicket, onLater: () => setView('home'), onOrders: () => openFromHome('orders'),
      blocked: blocked || Boolean(focusedId && !focusedTicket),
      onAdjust: onDraft ? async () => {
        try { await onDraft({ whenDraftExists: 'keep', prompt: t('panel.desk.adjustPrompt','请先用 lb_status 只读核对当前账户和权限。问我想调整哪份建议，解释风险和可选方案；不要创建或批准提案、申请授权、提交或修改订单。') }) }
        catch { window.alert(t('panel.home.failed','无法打开对话，请从侧边栏进入会话。')) }
      } : null,
      topic,
      data, live, brokerPaper, brokerLike, pendingTickets, cancelling,
      cancelDisabled: blocked || modeBusy || brokerPaperBusy || (live && !data.channels.credentials),
      onCancelOrder: cancelOrder,
      onReplaceOrder: !blocked && canOperateBrokerPaper(state.data) ? async row => {
        const raw = window.prompt(`${row.symbol} · 委托 ${row.id}\n当前限价 ${row.price}。仅支持更保守的价格（买单降价，卖单提价）。`, '')
        if (raw == null || !raw.trim()) return
        const price = Number(raw)
        if (!Number.isFinite(price) || price <= 0 || (row.side === 'Sell' ? price <= row.price : price >= row.price)) {
          window.alert('请输入有效且更保守的限价。')
          return
        }
        if (!window.confirm(`确认将长桥模拟委托 ${row.id}（${row.symbol}）的限价从 ${row.price} 改为 ${price}？`)) return
        try { await replaceBrokerPaperOrder(row, price) }
        catch (err) { window.alert(`${err.message || '改价未确认'}。请先核对委托状态，不要直接重试。`) }
      } : null,
      brokerPaperBusy: modeBusy || brokerPaperBusy || cancelling !== null,
      onBrokerPaperAction: runBrokerPaperAction,
      researchDraftsDisabled: modeBusy || Boolean(researchBusy),
      researchReceipt: researchReceipt?.mode === data.mode ? researchReceipt : null,
      onResearchDraftAction: runResearchDraftAction,
      onPaperReadonlyProbe: pipeline => api('/action', { method: 'POST', headers: operatorHeaders, body: JSON.stringify({ action: 'broker-paper-readonly-probe', pipeline, confirm: 'CHECK_PAPER_READONLY' }) }),
      trialBusy, trialReceipt,
      onPaperTrial: async (body, generation) => {
        const current = currentAccount()
        if (trialFlight.current) throw new Error('Trial busy')
        if (blocked || current?.mode !== 'paper' || !current.paperTrialAvailable || desk.uncertain(current)) {
          if (body.change && alive.current && current?.mode === 'paper') setTrialReceipt({ failed:true, invalid:true })
          throw new Error('Trial unavailable')
        }
        trialFlight.current = true
        setTrialBusy(true)
        try {
          const row = await api('/action', { method:'POST', headers:operatorHeaders, body:JSON.stringify({ ...body, mode:'paper' }) })
          if (row?.mode !== 'paper' || row.trialOnly !== true || !Number.isSafeInteger(row.generation) || row.generation < 0) throw new Error('Trial response')
          if (body.action==='paper-trial-read' && (typeof row.readOnly!=='boolean' || 'token' in row || 'expiresAt' in row)) throw new Error('Trial read response')
          if (body.change && (row.change !== body.change || row.generation !== generation+1)) throw new Error('Trial receipt')
          if (alive.current && currentAccount()?.paperTrialAvailable) setTrialReceipt(body.change ? { change:body.change, generation:row.generation } : null)
          return row
        } catch (error) {
          if (body.change && alive.current && currentAccount()?.paperTrialAvailable) setTrialReceipt({ failed:true, invalid:['TRIAL_CHANGED','TRIAL_CONFIRM','TRIAL_SCOPE','TEAM_PAPER_ONLY'].includes(error.code) })
          throw error
        } finally {
          trialFlight.current = false
          if (alive.current) setTrialBusy(false)
        }
      },
      onKnowledgeAction: (action, body) => api('/action', { method: 'POST', headers: operatorHeaders, body: JSON.stringify({ ...body, action }) }),
      onAgentPaperPairing: (action, body = {}) => {
        if ((blocked || desk.uncertain(currentAccount() || {})) && (['agent-paper-request-approve','agent-paper-replace-approve','agent-paper-cancel-approve'].includes(action) || body.confirm === 'BIND_AGENT_PAPER_DIRECT')) throw new Error('Verify account first')
        if (!currentAccount()?.agentPaperPairingAvailable) throw new Error('模拟盘配对已关闭。')
        return api('/action', { method: 'POST', headers: operatorHeaders, body: JSON.stringify({ ...body, action }) })
      },
      closeDisabled: blocked || modeBusy || closeBusy,
      onClosePosition: askClosePosition,
    }

    const topActions = [
      data.mode === 'paper'
        ? h('button', {
            key: 'limits',
            type: 'button',
            className: 'lbt-btn',
            onClick: resetPaperLimits,
            disabled: limitsBusy || modeBusy,
            title: '把插件模拟盘的当日/管线计数清零，便于继续测试；不影响长桥模拟盘和实盘。',
          }, limitsBusy ? '刷新中…' : t('panel.limits.reset', '刷新额度'))
        : null,
      h('button', {
        key: 'auto',
        type: 'button',
        className: 'lbt-btn',
        onClick: () => setAutoRefresh((value) => !value),
        title: autoRefresh ? `每 ${POLL_MS / 1000} 秒自动刷新，点一下暂停` : '暂停中，点一下恢复自动刷新',
        'aria-pressed': autoRefresh,
      }, autoRefresh ? t('panel.autoRefresh.on', '自动刷新中') : t('panel.autoRefresh.off', '已暂停刷新')),
      h('button', {
        key: 'refresh',
        type: 'button',
        className: 'lbt-btn lbt-topbar-refresh',
        onClick: () => load(),
        disabled: state.loading,
      }, state.loading ? t('panel.action.loading', '刷新中…') : t('panel.action.refresh', '刷新')),
    ]

    const settingsBusy = poolBusy || pipelineBusy
    const locked = modeBusy || accountBusy || settingsBusy || dialogOpen || !!researchBusy || trialBusy
    const select = key => {
      if (locked) return
      if (key === 'settings') return openFromHome('settings')
      setSection(key)
      setView('home')
    }
    const frame = { select, count: model.tasks.length, disabled: locked, page: view === 'settings' ? 'settings' : section }
    const back = h(home.Back, { disabled: locked, text: t('panel.desk.back','返回'), onClick: () => setView('home') })
    if (view === 'home' || (focus && !topic)) {
      return h('div', { className: 'lbt-root lbh-shell', key: 'home' }, h(Style, null), h(desk.Frame, frame, h(desk.Workbench, {
        key: data.mode, data, page: section, model, select, goal: goal?.mode === data.mode ? goal : null, saveGoal, operator: workspaceProps, label: home.label, modeName: home.modeName, accountSummary: home.accountSummary,
        loading: state.loading, stale: Boolean(state.error), autoRefresh, onIgnore: setHandled, onResume: () => { setAutoRefresh(true); load() },
        onOpen: openFromHome, onRefresh: () => load(), onChat: () => layout.selectPanel(null), onDraft,
        onBrief: onDraft ? () => onDraft(home.checkAccountDraft()) : null,
      })))
    }
    const modePicker = h(ModeSwitch, { mode: data.mode, choices, busy: modeBusy || accountBusy || settingsBusy, onPick: pick })
    const environment = h(EnvLine, { live, brokerPaper, brokerPaperReadOnly: data.brokerPaperReadOnly,
      brokerPaperOperator: canOperateBrokerPaper(data), credentials: data.channels.credentials })
    return h('div', { className: 'lbt-root lbh-shell', key: 'details' },
      h(Style, null),
      h(desk.Frame, frame, h('div', { className: topic ? 'lbt-page lbx-page lba' : 'lbt-page lbx-page lbx-advanced lba' },
        h('div',{className:'lbw-line'},back,topic && topic !== 'settings' ? topActions.slice(1) : null),
        blocked && !state.error ? h('div',{role:'alert',className:'lbt-banner lbt-warn'},t('panel.home.uncertain','有订单还没确认结果，可能已经成交。请先核对，不要重复提交。')) : null,
        topic ? h('h1', { className: 'lbh-heading', ref: titleRef, tabIndex: -1 }, home.label(topic), h('span', { className: 'lbh-mode', 'data-live': live }, home.modeName(data)))
          : h(TopBar, { titleRef, mode: home.modeName(data), live, source: data.source,
              actions: view === 'settings' ? null : topActions.slice(1),
              modeSwitch: view === 'settings' ? null : modePicker, environment }),
        h(StatusBanners, {
          live,
          credentials: data.channels.credentials,
          error: modeError || state.error,
          quotaFull,
          quotaHot,
          quotaText,
        }),
        topic ? null : h(ViewTabs, { view, onSelect: setView, onKeyDown: onTabKeyDown }),
        topic === 'account' ? h('div', { className: 'lbh lbh-detail' }, h(home.Account, { data })) : null,

        view === 'trade'
          ? h(topic ? 'section' : ViewPanel, { view: 'trade' },
              h(OverviewView, { p: overviewProps, topic, onManagePipelines: () => { setView('pipelines'); globalThis.document?.getElementById('lbt-tab-pipelines')?.focus() }, onWorkspace: () => openWorkspace() }),
              h(Footer, { generatedAt: data.generatedAt, autoRefresh }))
          : view === 'knowledge'
            ? h(topic ? 'section' : ViewPanel, { view: 'knowledge' }, h(knowledge.KnowledgeWorkspace, { onAction: workspaceProps.onKnowledgeAction }))
          : view === 'settings'
            ? h(topic ? 'section' : ViewPanel, { view: 'settings' },
                h(SettingsPage, {
                  key: data.mode, data, modePicker, environment,
                  reset: topActions[0], refresh: topActions.slice(1),
                  busy: settingsBusy || modeBusy || accountBusy,
                  poolBusy, stale: Boolean(state.error),
                  onAdvice: typeof workspace?.startSession === 'function' ? async () => {
                    await workspace.startSession(undefined, { whenDraftExists: 'keep', prompt: t('panel.options.prompt', '请只读查看长桥当前账户权限和预算分配，用日常语言解释短线、长线比例和风险。先问我的目标，再拟一份方案供我考虑。不要修改设置、申请权限或交易。') })
                    await layout.selectPanel(null)
                  } : null,
                  onAllocate: allocatePools,
                  onGoPipelines: () => openFromHome('pipelines'),
                  onSaveCaps: savePipelineCaps,
                }))
            : view === 'pipelines'
              ? h(topic ? 'section' : ViewPanel, { view: 'pipelines' },
                  h(PipelinesManage, {
                    data,
                    busy: pipelineBusy,
                    error: pipelineError,
                    onOpen: openPipeline,
                    onCreate: openCreatePipeline,
                    onToggle: togglePipeline,
                    onRemove: askRemovePipeline,
                  }))
              : view === 'crews'
                ? h(topic ? 'section' : ViewPanel, { view: 'crews' }, h(CrewsManage, {
                    data,
                    busy: pipelineBusy,
                    error: pipelineError,
                    brief: crewBrief, onHideBrief: () => setCrewBrief(null),
                    onOpenTeam: openCrew,
                    onPrompt: showCrewPrompt,
                    onRotate: askRotateCrew,
                    onClose: askCloseCrew,
                    onRemove: askRemoveCrew,
                    onDetail: openCrewDetail,
                    onWorkspace: openWorkspace,
                  }))
                : h(topic ? 'section' : ViewPanel, { view: 'workspace' }, h(WorkspacePage, {
                    p: workspaceProps,
                    orderError: orderError?.mode === data.mode ? orderError.message : null,
                    collaboration: { autoRefresh, disabled: modeBusy, onStart: startCollaboration, onRefresh: refreshCollaboration },
                    pilot: {
                      busy: pilotBusy || modeBusy, error: pilotError,
                      selectedPipeline: workspacePipeline, reviewingResearch, blocked:workspaceProps.blocked, focusedId,
                      onSelectPipeline: id => { if (!researchWrite(researchPending.current)) setWorkspacePipeline(id) },
                      teamContext, teamReport, teamDraftReport,
                      onPilotActivate: row => {
                        if (window.confirm(`激活 ${row.pipeline} 本地模拟盘试点？不包含券商或实盘权限。配置摘要：${row.digest}`)) {
                          runPilotAction('team-pilot-activate', { pipeline: row.pipeline, digest: row.digest, confirm: 'ACTIVATE_PAPER' })
                        }
                      },
                      onPortfolioApprove: row => {
                        if (window.confirm(`批准受管本地模拟盘共享额度？\n${JSON.stringify(row.policy, null, 2)}`)) {
                          runPilotAction('team-portfolio-approve', { digest: row.policy.digest, confirm: 'APPROVE_LOCAL_PAPER_PORTFOLIO' })
                        }
                      },
                      onTeamReport: (action, row, extra = {}) => runPilotAction(action, { pipeline: row.pipeline, ...extra }),
                      onCycle: (name, row) => {
                        const body = { pipeline: row.pipeline, digest: row.digest, fence: row.cycle?.fence }
                        if (name === 'resume') {
                          if (!window.confirm(`恢复 ${row.pipeline} 的本时隙？旧票据将失效，额度不变。仅限本地模拟盘。`)) return
                          body.confirm = 'RESUME_EMPTY_PAPER_CYCLE'
                        }
                        return runPilotAction(`team-cycle-${name}`, body)
                      },
                      onPilotPause: row => runPilotAction('team-pilot-pause', { pipeline: row.pipeline }),
                    },
                  })),

        crewDetail
          ? h(CrewDetailModal, {
              detail: crewDetail,
              busy: crewDetailBusy,
              onClose: closeCrewDetail,
            })
          : null,

        removeTarget
          ? h(DeleteConfirm, {
              title: removeTarget.title,
              hint: removeTarget.hint,
              phrase: removeTarget.phrase,
              confirmLabel: removeTarget.confirmLabel,
              busyLabel: removeTarget.busyLabel,
              busy: removeBusy,
              error: removeError,
              onCancel: () => {
                if (!removeBusy) {
                  setRemoveTarget(null)
                  setRemoveError(null)
                }
              },
              onConfirm: confirmRemove,
            })
          : null,

        closeTarget
          ? h(ClosePositionConfirm, {
              target: closeTarget,
              busy: closeBusy,
              error: closeError,
              onCancel: () => {
                if (!closeBusy) {
                  setCloseTarget(null)
                  setCloseError(null)
                }
              },
              onConfirm: confirmClosePosition,
            })
          : null,

        pipelineDialog?.kind === 'create'
          ? h(PipelineCreateModal, {
              busy: pipelineBusy,
              error: pipelineError,
              onCancel: closePipelineDialog,
              onSubmit: createPipeline,
            })
          : null,
        pipelineDialog?.kind === 'detail'
          ? h(PipelineDetailModal, {
              onPolicyAction: (action, body) => api('/action', { method: 'POST', headers: operatorHeaders, body: JSON.stringify({ ...body, action }) }),
              detail: pipelineDetail,
              busy: pipelineBusy,
              error: pipelineError || pipelineDetail?.error,
              active: !removeTarget,
              onClose: closePipelineDialog,
              onToggle: togglePipeline,
              onSaveCaps: savePipelineCaps,
              onSaveSymbols: savePipelineSymbols,
              onCrewOpen: (pipelineId) => showCrewPrompt(pipelineId),
              onCrewCreate: openCrew,
              onCrewRotate: askRotateCrew,
              onCrewClose: askCloseCrew,
              brief: crewBrief,
            })
          : null,
        confirmOpen
          ? h(ConfirmLive, {
              busy: modeBusy,
              error: confirmError,
              onCancel: () => setConfirmOpen(false),
              onConfirm: (text) => switchMode('live', text),
            })
          : null)))
  }

  // ---- 侧边栏图标（betterSidebar 注册用）---------------------------------

  return { TradePage }
})
