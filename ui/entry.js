// entry — 插件入口：注册面板、注册侧边栏，并把测试要看的东西挂出去。
// 约定：factory 里不做副作用，定时器/监听都交给 ctx.effect，返回清理函数。
define('entry', [
  'core/locale',
  'core/constants',
  'core/format',
  'components/icon',
  'components/table',
  'components/dialogs',
  'components/PipelineCreateModal',
  'components/PipelineDetailModal',
  'components/CrewDetailModal',
  'pages/TradePage',
  'pages/SettingsPage',
  'pages/PipelinesManage',
  'pages/CrewsManage',
], (locale, constants, format, icon, table, dialogs, createModal, detailModal, crewDetailModal, tradePage, settingsPage, pipelinesManage, crewsManage) => {
  const { t, adoptHostLocale } = locale
  const { PANEL_ID } = constants
  const { parseSymbols, money, percent, pct, pnlTone, timeText } = format
  const { DEFAULT_CAPS, KIND_LABEL, RISK_LABEL } = constants
  const { PanelIcon } = icon
  const { Table } = table
  const { DeleteConfirm, ClosePositionConfirm } = dialogs
  const { PipelineCreateModal } = createModal
  const { PipelineDetailModal } = detailModal
  const { CrewDetailModal } = crewDetailModal
  const { TradePage } = tradePage
  const { SettingsPage } = settingsPage
  const { PipelinesManage } = pipelinesManage
  const { CrewsManage } = crewsManage

  return {
    inject: ['slots', 'layout'],
    apply(ctx) {
      adoptHostLocale(ctx)
      if (!ctx.slots?.inject) return
      // Hot reload can run apply() again without disposing the previous registration.
      // A duplicate slot registration throws and the panel silently loses its body,
      // so drop our own previous mount first.
      const previous = globalThis.__longbridgeTraderPanelDispose
      if (typeof previous === 'function') {
        try {
          previous()
        } catch {
          // the old mount is gone already; nothing to undo
        }
        globalThis.__longbridgeTraderPanelDispose = null
      }
      function panel() {
        let workspace
        try { workspace = ctx.get?.('uiWorkspace') } catch { /* optional on older clients */ }
        return h(TradePage, { layout: ctx.layout, workspace })
      }
      ctx.effect(() => {
        const disposers = [
          ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, panel)),
          ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, label: t('panel.sidebar.label', '长桥助手') }, (props) => h(PanelIcon, props))),
        ]
        let disposed = false
        const dispose = () => {
          if (disposed) return
          disposed = true
          for (const stop of disposers.reverse()) stop()
          if (globalThis.__longbridgeTraderPanelDispose === dispose) globalThis.__longbridgeTraderPanelDispose = null
        }
        globalThis.__longbridgeTraderPanelDispose = dispose
        return dispose
      }, 'longbridge-trader panel')

      // dsh-better-sidebar replaces the host sidebar and only lists plugins
      // that register a tab through its own service. Feature-detect it so the
      // plugin still works in a bare DSH profile without that plugin.
      let betterSidebar = null
      try {
        if (typeof ctx.get === 'function') betterSidebar = ctx.get('betterSidebar') || null
      } catch {
        betterSidebar = null
      }
      if (betterSidebar && typeof betterSidebar.registerTab === 'function') {
        ctx.effect(() => {
          try {
            return betterSidebar.registerTab({
              id: PANEL_ID,
              title: t('panel.sidebar.label', '长桥助手'),
              description: t('panel.home.title', '长桥助手'),
              order: 90,
              icon: (size) => h(PanelIcon, { width: size || 18, height: size || 18 }),
              component: panel,
            })
          } catch (error) {
            console.warn('[longbridge-trader] better-sidebar tab registration failed', error)
            return () => {}
          }
        }, 'longbridge-trader better-sidebar tab')
      }
    },
    __testing: {
      TradePage,
      PanelIcon,
      PipelineCreateModal,
      PipelineDetailModal,
      PipelinesManage,
      CrewsManage,
      SettingsPage,
      CrewDetailModal,
      DeleteConfirm,
      ClosePositionConfirm,
      Table,
      money,
      percent,
      pct,
      pnlTone,
      timeText,
    },
    __internals: { parseSymbols, DEFAULT_CAPS, KIND_LABEL, RISK_LABEL },
  }
})
