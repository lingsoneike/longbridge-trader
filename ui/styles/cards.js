// styles/cards — 卡片、总览两栏、管线速览
define('styles/cards', [], () => ({ css: `
.lbt-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
.lbt-two { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; }
.lbt-card { border: 1px solid var(--lbt-border); border-radius: 10px; background: var(--lbt-bg-sub); padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.lbt-card-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.lbt-card-head h3 { margin: 0; font-size: 13px; font-weight: 600; }
.lbt-muted { color: var(--lbt-mute); font-size: 11px; }
.lbt-empty { color: var(--lbt-mute); font-size: 12px; margin: 4px 0; }
.lbt-table { width: 100%; border-collapse: collapse; font-size: 12px; background: var(--lbt-bg); }
.lbt-table th { position: sticky; top: 0; background: var(--lbt-bg-sub); color: var(--lbt-sub); font-weight: 500; text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--lbt-border); z-index: 1; }
.lbt-table td { padding: 6px 8px; border-bottom: 1px solid var(--lbt-border); white-space: nowrap; }
.lbt-table tr:hover td { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.03)); }
.lbt-num { text-align: right; font-variant-numeric: tabular-nums; }
.lbt-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--lbt-sub); }
.lbt-up { color: var(--lbt-danger); }
.lbt-down { color: var(--lbt-ok); }
.lbt-kv { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 0; font-size: 12px; }
.lbt-kv dt { color: var(--lbt-mute); }
.lbt-kv dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
.lbt-details { margin-top: 2px; font-size: 12px; }
.lbt-details summary { cursor: pointer; color: var(--lbt-sub); font-size: 11px; }
.lbt-details summary:hover { color: var(--lbt-text); }
.lbt-details .lbt-table { margin-top: 6px; }
.lbt-weights { display: flex; gap: 16px; font-size: 12px; color: var(--lbt-sub); }
.lbt-weight strong { color: var(--lbt-text); font-size: 16px; margin-left: 6px; }
.lbt-foot { color: var(--lbt-mute); font-size: 11px; padding-top: 4px; }
.lbt-table-wrap { overflow: auto; border-radius: 8px; }
.lbt-card-flush .lbt-table-wrap { border-radius: 0; }
/* 两栏总览：左「正在发生」右「额度与管线」 */
.lbt-columns { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); gap: 12px; align-items: start; }
.lbt-columns-even { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.lbt-col { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.lbt-overview { display: flex; flex-direction: column; gap: 12px; }
.lbt-card-flush { padding: 0; overflow: hidden; }
.lbt-card-flush .lbt-card-head { padding: 12px 14px 0; }
.lbt-card-hint { color: var(--lbt-mute); font-size: 11px; }
/* 管线速览：一行一条线，取代原来塞进窄卡片的 10 列表格 */
.lbt-plist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.lbt-plist-row { display: flex; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--lbt-border); min-width: 0; }
.lbt-plist-row:last-child { border-bottom: 0; }
.lbt-plist-off { opacity: .55; }
.lbt-plist-main { display: flex; align-items: baseline; gap: 6px; min-width: 0; flex: 1 1 auto; border: 0; background: transparent; font: inherit; color: inherit; text-align: left; cursor: pointer; padding: 0; }
.lbt-plist-main:hover { color: var(--lbt-brand); }
.lbt-plist-id { flex: 0 0 auto; }
.lbt-plist-name { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lbt-plist-dir { font-size: 11px; color: var(--lbt-mute); white-space: nowrap; }
.lbt-plist-usage { display: flex; align-items: center; gap: 6px; flex: 0 1 auto; width: 110px; }
.lbt-plist-num { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--lbt-sub); white-space: nowrap; }
.lbt-plist-usage .lbt-meter { flex: 1 1 auto; }
.lbt-plist-daily { font-size: 11px; color: var(--lbt-sub); font-variant-numeric: tabular-nums; white-space: nowrap; }
.lbt-plist-more { font-size: 11px; color: var(--lbt-mute); padding: 6px 0 0; }
` }))
