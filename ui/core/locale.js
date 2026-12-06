// locale — core/locale
define('core/locale', [], () => {
  // Panel copy that the host can localize. The locale/*.json files carry the same
  // keys; the English map is embedded because the module loader only exposes React.
  // Uncovered on purpose (main reviewer records these): table headers, card titles
  // and hints, long explanatory paragraphs, settings form labels, pipeline/crew
  // detail field labels, and dynamic banners built from server numbers.
  const EN_PANEL = {
    'panel.title': 'Longbridge trading',
    'panel.sidebar.label': 'Trading',
    'panel.views': 'Panel views',
    'panel.view.trade': 'Trading',
    'panel.view.workspace': 'Workspace',
    'panel.workspace.open': 'Open workspace',
    'panel.view.pipelines': 'Pipelines',
    'panel.view.crews': 'Teams',
    'panel.view.settings': 'Settings',
    'panel.mode.group': 'Trading mode',
    'panel.mode.paper': 'Paper',
    'panel.mode.live': 'Live',
    'panel.refresh': 'Refresh',
    'panel.refreshing': 'Refreshing…',
    'panel.autoRefresh.on': 'Auto-refresh on',
    'panel.autoRefresh.off': 'Refresh paused',
    'panel.action.cancel': 'Cancel',
    'panel.action.close': 'Close',
    'panel.action.save': 'Save',
    'panel.action.saving': 'Saving…',
    'panel.action.delete': 'Delete',
    'panel.action.confirmDelete': 'Confirm delete',
    'panel.action.create': 'Create pipeline',
    'panel.action.creating': 'Creating…',
    'panel.live.title': 'Switch to live?',
    'panel.live.body': 'Live mode sends real broker orders and is no longer protected by the paper ledger. Tickets, confidence gates and risk caps still apply, but fills cannot be undone.',
    'panel.live.hint': 'Type LIVE (uppercase) to confirm:',
    'panel.live.placeholder': 'LIVE',
    'panel.live.action': 'Switch to live',
    'panel.live.busy': 'Switching…',
    'panel.delete.hint': 'Deleting is a human decision: type DELETE to continue.',
    'panel.typedConfirm.hint': 'Type the phrase above to continue.',
    'panel.closePosition.action': 'Close at market',
    'panel.closePosition.busy': 'Closing…',
    'panel.rotate.title': 'Rotate this team token?',
    'panel.rotate.action': 'Confirm rotation',
    'panel.rotate.busy': 'Rotating…',
    'panel.closeCrew.title': 'Close this team?',
    'panel.closeCrew.action': 'Confirm close',
    'panel.closeCrew.busy': 'Closing…',
    'panel.crew.open': 'Open team',
    'panel.crew.prompt': 'View prompt',
    'panel.crew.rotate': 'Rotate token',
    'panel.crew.close': 'Close team',
    'panel.crew.reopen': 'Reopen',
    'panel.crew.delete': 'Delete',
    'panel.pipeline.view': 'View',
    'panel.settings.confidenceHint': 'Proposals below this value are rejected by the server',
    'panel.settings.save': 'Save allocation',
    'panel.quota.full': "Today's order quota is used up",
    'panel.quota.hot': "Today's quota is nearly used up",
    'panel.quota.remaining': 'Remaining (strictest currency)',
    'panel.quota.usedUp': 'Used up today',
    'panel.table.currency': 'Currency',
    'panel.table.trades': 'Trades',
    'panel.table.realized': 'Realized',
    'panel.table.fees': 'Fees',
    'panel.table.wins': 'Wins / losses',
    'panel.table.unrealized': 'Unrealized',
    'panel.performance.mixed': 'Per-currency totals; cross-currency sums are not comparable.',
  }

  // i18n coverage is deliberately partial; the panel namespace covers navigation,
  // tabs, primary buttons and confirm dialogs. Not covered yet (still Chinese):
  // table headers, card titles/hints, settings form labels (weights, notes, focus),
  // pipeline/crew detail field labels, dynamic banner sentences, row aria-labels,
  // inline errors, and the long read-only explanations.
  // The host may inject its own panel dictionary (ctx.i18n/ctx.locale) or a locale id.
  let hostPanelStrings = null
  let hostPanelLocale = null
  let detectedLocale

  function detectLocale() {
    if (detectedLocale !== undefined) return detectedLocale
    // Node also exposes navigator.language; require a real document so the panel
    // tests and SSR keep the Chinese source strings.
    const inBrowser = Boolean(globalThis.window?.document)
    const language = globalThis.navigator?.language || ''
    detectedLocale = inBrowser && language ? language : 'zh'
    return detectedLocale
  }

  function t(key, fallback) {
    if (hostPanelStrings) {
      // The injected dictionary may be flat (with or without the namespace)
      // or nested, so check all three shapes before falling back.
      const short = key.startsWith('panel.') ? key.slice(6) : key
      if (typeof hostPanelStrings[key] === 'string') return hostPanelStrings[key]
      if (typeof hostPanelStrings[short] === 'string') return hostPanelStrings[short]
      let node = hostPanelStrings
      for (const part of short.split('.')) {
        if (!node || typeof node !== 'object') { node = undefined; break }
        node = node[part]
      }
      if (typeof node === 'string') return node
    }
    const locale = String(hostPanelLocale || detectLocale() || '').toLowerCase()
    if (locale.startsWith('en') && typeof EN_PANEL[key] === 'string') return EN_PANEL[key]
    return fallback
  }

  function adoptHostLocale(ctx) {
    // Cordis throws when an uninjected service property is read, so resolve
    // optional host services through ctx.get() behind a guard.
    let i18n = null
    let locale = null
    try {
      if (typeof ctx.get === 'function') i18n = ctx.get('i18n') || null
    } catch {
      i18n = null
    }
    try {
      if (typeof ctx.get === 'function') locale = ctx.get('locale') || null
    } catch {
      locale = null
    }
    const bundle = i18n?.panel || locale?.panel || i18n?.messages?.panel || locale?.messages?.panel
    if (bundle && typeof bundle === 'object') hostPanelStrings = bundle
    const id = i18n?.locale || locale?.current || locale?.id || locale?.lang
    if (typeof id === 'string') hostPanelLocale = id
  }

  return { EN_PANEL, t, detectLocale, adoptHostLocale }
})
