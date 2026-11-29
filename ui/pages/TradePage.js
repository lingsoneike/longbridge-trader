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
], (locale, format, constants, apiModule, primitives, table, modeSwitch, dialogs, createModal, detailModal, crewDetailModal, styles, topbar, banners, tabs, footer, overview, settingsPage, pipelinesManage, crewsManage) => {
  const { t, EN_PANEL } = locale
  const { money, num, percent, pct, parseSymbols, timeText, dailyQuota, driftRatio, pnlTone } = format
  const { POLL_MS, VIEWS, POOL_LABEL, STATUS_LABEL, STATUS_TONE, TICKET_ORDER, GUARD_LABEL, CREW_ROLE_LABEL } = constants
  const { api } = apiModule
  const { Card, Field, Badge, Empty, Stat, Meter } = primitives
  const { Table } = table
  const { ModeSwitch } = modeSwitch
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
  function TradePage({ layout }) {
    const [state, setState] = React.useState({ loading: true, data: null, error: null })
    const [modeBusy, setModeBusy] = React.useState(false)
    const [confirmOpen, setConfirmOpen] = React.useState(false)
    const [confirmError, setConfirmError] = React.useState(null)
    const [pipelineDialog, setPipelineDialog] = React.useState(null)
    const [pipelineBusy, setPipelineBusy] = React.useState(false)
    const [pipelineError, setPipelineError] = React.useState(null)
    const [pipelineDetail, setPipelineDetail] = React.useState(null)
    const [crewBrief, setCrewBrief] = React.useState(null)
    const [autoRefresh, setAutoRefresh] = React.useState(true)
    const [view, setView] = React.useState('trade')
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
    const detailSeq = React.useRef(0)
    const crewSeq = React.useRef(0)
    const [cancelling, setCancelling] = React.useState(null)

    React.useEffect(() => () => {
      alive.current = false
    }, [])

    const load = React.useCallback(async (quiet) => {
      // Only the newest snapshot may paint. A slow poll from before a mode
      // switch must not overwrite the fresh state with a stale one.
      const seq = ++loadSeq.current
      if (!quiet) setState((prev) => ({ ...prev, loading: true }))
      try {
        const data = await api('/snapshot')
        if (alive.current && seq === loadSeq.current) setState({ loading: false, data, error: null })
      } catch (error) {
        if (alive.current && seq === loadSeq.current) setState((prev) => ({ ...prev, loading: false, error: error.message }))
      }
    }, [])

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
        await api('/action', {
          method: 'POST',
          body: JSON.stringify({ action: 'pipeline-update', pipeline: id, confirm: 'UPDATE', patch: { caps } }),
        })
        await load(true)
        // A detail switch while the update was in flight must win over this reload.
        if (detailSeq.current === seq) await loadDetail(id)
      } catch (error) {
        setPipelineError(error.message)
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

    const cancelOrder = async (orderId) => {
      if (cancelling) return
      setCancelling(orderId)
      setPipelineError(null)
      try {
        await api('/action', {
          method: 'POST',
          body: JSON.stringify({ action: 'order-cancel', orderId }),
        })
        await load(true)
      } catch (error) {
        setState((prev) => ({ ...prev, error: error.message }))
      } finally {
        if (alive.current) setCancelling(null)
      }
    }

    const confirmClosePosition = async (target) => {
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
      } catch (error) {
        setPipelineError(error.message)
      } finally {
        if (alive.current) setPipelineBusy(false)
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
        load(true)
        // 详情弹窗开着的时候也要跟着刷新，否则看的是打开那一刻的旧数字。
        if (pipelineDialog?.kind === 'detail') loadDetail(pipelineDialog.id, true)
      }, POLL_MS)
      return () => clearInterval(timer)
    }, [load, loadDetail, autoRefresh, pipelineDialog?.kind, pipelineDialog?.id])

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

    const switchMode = async (next, confirm) => {
      setModeBusy(true)
      setConfirmError(null)
      try {
        await api('/mode', { method: 'POST', body: JSON.stringify({ mode: next, confirm }) })
        setConfirmOpen(false)
        await load(true)
      } catch (error) {
        if (error.code === 'CONFIRM_REQUIRED' || error.code === 'LIVE_NOT_READY') setConfirmError(error.message)
        else setState((prev) => ({ ...prev, error: error.message }))
      } finally {
        setModeBusy(false)
        if (alive.current) setState((prev) => ({ ...prev }))
      }
    }

    const pick = (next) => {
      if (next === 'live') {
        setConfirmError(null)
        setConfirmOpen(true)
        return
      }
      switchMode(next)
    }

    const resetPaperLimits = async () => {
      if (limitsBusy) return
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
    if (!data && state.loading) {
      return h('div', { className: 'lbt-root' }, h(Style, null), h(Empty, null, '正在加载交易面板…'))
    }
    if (!data) {
      return h('div', { className: 'lbt-root' }, h(Style, null),
        h(Empty, null, `读取失败：${state.error || '未知错误'}`),
        h('button', { type: 'button', className: 'lbt-btn', onClick: () => load() }, '重试'))
    }

    const live = data.mode === 'live'
    const brokerPaper = data.mode === 'broker-paper'
    const brokerLike = live || brokerPaper
    const sourceTone = data.source.includes('CLI') || data.source.includes('长桥 OpenAPI') ? 'ok' : data.source.includes('腾讯') ? 'warn' : 'neutral'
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
    const pendingTickets = (data.tickets || []).filter((ticket) => ticket.status === 'approved' || ticket.status === 'proposed')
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

    const overviewProps = {
      data, live, brokerPaper, brokerLike, sourceTone,
      quota, quotaFull, quotaHot, quotaText, settings, drift,
      perf, perfByCurrency, perfMixed, accountByCurrency,
      cashText, marketText, marketTotals, positionsCount, totalUnrealized,
      pendingTickets, restingCount, guardCount, cancelling,
      onCancelOrder: cancelOrder,
      onOpenPipeline: openPipeline,
      onCreatePipeline: openCreatePipeline,
      setCloseTarget, setCloseError,
    }

    const topBadges = [
      h(Badge, { key: 'mode', tone: live ? 'danger' : 'neutral' }, live ? '实盘' : brokerPaper ? '长桥模拟' : '插件模拟'),
      h(Badge, { key: 'source', tone: sourceTone, title: '行情来源' }, data.source),
      h(Badge, { key: 'cli', tone: data.channels.cli ? 'ok' : 'neutral' }, data.channels.cli ? 'CLI 已登录' : 'CLI 未就绪'),
      h(Badge, { key: 'cred', tone: data.channels.credentials ? 'ok' : 'neutral' }, data.channels.credentials ? 'OpenAPI 凭证' : '无 OpenAPI 凭证'),
    ]

    const topActions = [
      h(ModeSwitch, { key: 'mode', mode: data.mode, busy: modeBusy, onPick: pick }),
      data.mode === 'paper'
        ? h('button', {
            key: 'limits',
            type: 'button',
            className: 'lbt-btn lbt-btn-sm',
            onClick: resetPaperLimits,
            disabled: limitsBusy,
            title: '把插件模拟盘的当日/管线计数清零，便于继续测试；不影响长桥模拟盘和实盘。',
          }, limitsBusy ? '刷新中…' : t('panel.limits.reset', '刷新额度'))
        : null,
      h('button', {
        key: 'auto',
        type: 'button',
        className: 'lbt-btn lbt-btn-sm',
        onClick: () => setAutoRefresh((value) => !value),
        title: autoRefresh ? `每 ${POLL_MS / 1000} 秒自动刷新，点一下暂停` : '暂停中，点一下恢复自动刷新',
        'aria-pressed': autoRefresh,
      }, autoRefresh ? t('panel.autoRefresh.on', '自动刷新中') : t('panel.autoRefresh.off', '已暂停刷新')),
      h('button', {
        key: 'refresh',
        type: 'button',
        className: 'lbt-btn',
        onClick: () => load(),
        disabled: state.loading,
      }, state.loading ? t('panel.action.loading', '刷新中…') : t('panel.action.refresh', '刷新')),
    ]

    return h('div', { className: 'lbt-root' },
      h(Style, null),
      h('div', { className: 'lbt-page' },
        h(TopBar, { badges: topBadges, actions: topActions }),
        h(EnvLine, { mode: data.mode, live, brokerPaper, credentials: data.channels.credentials }),
        h(StatusBanners, {
          mode: data.mode,
          live,
          brokerPaper,
          credentials: data.channels.credentials,
          error: state.error,
          quotaFull,
          quotaHot,
          quotaText,
        }),
        h(ViewTabs, { view, onSelect: setView, onKeyDown: onTabKeyDown }),

        view === 'trade'
          ? h(ViewPanel, { view: 'trade' },
              h(OverviewView, { p: overviewProps, onManagePipelines: () => setView('pipelines') }),
              h(Footer, { generatedAt: data.generatedAt, autoRefresh }))
          : view === 'settings'
            ? h(ViewPanel, { view: 'settings' },
                h(SettingsPage, {
                  data,
                  busy: poolBusy || pipelineBusy,
                  error: poolError || pipelineError,
                  onAllocate: allocatePools,
                  onGoPipelines: () => setView('pipelines'),
                  onSaveCaps: savePipelineCaps,
                }))
            : view === 'pipelines'
              ? h(ViewPanel, { view: 'pipelines' },
                  h(PipelinesManage, {
                    data,
                    busy: pipelineBusy,
                    error: pipelineError,
                    onOpen: openPipeline,
                    onCreate: openCreatePipeline,
                    onToggle: togglePipeline,
                    onRemove: askRemovePipeline,
                  }))
              : h(ViewPanel, { view: 'crews' },
                  h(CrewsManage, {
                    data,
                    busy: pipelineBusy,
                    error: pipelineError,
                    brief: crewBrief,
                    onOpenTeam: openCrew,
                    onPrompt: showCrewPrompt,
                    onRotate: askRotateCrew,
                    onClose: askCloseCrew,
                    onRemove: askRemoveCrew,
                    onDetail: openCrewDetail,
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
          : null))
  }

  // ---- 侧边栏图标（betterSidebar 注册用）---------------------------------

  return { TradePage }
})
