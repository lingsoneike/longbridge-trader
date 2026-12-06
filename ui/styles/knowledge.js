define('styles/knowledge', [], () => ({ css: `
/* Shared finish for all Longbridge views; account and action semantics stay unchanged. */
.lbt-root { --lbt-radius-panel: 14px; --lbt-radius-control: 8px; --lbt-hover: color-mix(in srgb, var(--lbt-brand) 7%, var(--lbt-bg)); }
.lbt-root :is(.lbt-topbar,.lbt-card,.lbt-pilot-card,.lbt-modal-card) { border-radius: var(--lbt-radius-panel); }
.lbt-root :is(.lbt-card,.lbt-pilot-card) { background: var(--lbt-bg); }
.lbt-root :is(.lbt-btn, input:not([type=checkbox]):not([type=radio]), select, textarea) { border-radius: var(--lbt-radius-control); }
.lbt-root :is(button, input, select, textarea, summary):focus-visible { outline: 2px solid var(--lbt-brand); outline-offset: 2px; }
.lbt-root .lbt-btn:not(.lbt-btn-primary):not(.lbt-btn-danger):hover:not(:disabled), .lbt-root summary:hover { background: var(--lbt-hover); }
.lbt-root .lbt-table th { background: var(--lbt-bg-sub); color: var(--lbt-sub); font-weight: 600; }
.lbt-root .lbt-table tbody tr:hover { background: var(--lbt-hover); }
.lbt-root .lbt-table td { font-variant-numeric: tabular-nums; }
.lbt-root .lbt-modal-actions { flex-wrap: wrap; }
.lbt-knowledge { width: min(100%, 760px); margin: 12px auto 36px; display: grid; gap: 22px; min-width: 0; }
.lbt-knowledge h3, .lbt-knowledge h4 { margin: 0 0 12px; font-weight: 650; }
.lbt-knowledge h3 { font-size: 25px; letter-spacing: -.02em; }
.lbt-knowledge h4 { font-size: 14px; }
.lbt-knowledge p { margin: 7px 0; line-height: 1.6; overflow-wrap: anywhere; }
.lbt-knowledge form, .lbt-knowledge-result { display: grid; gap: 10px; border: 1px solid var(--lbt-border); border-radius: 14px; padding: 16px; background: var(--lbt-bg-sub); }
.lbt-knowledge textarea { padding: 12px; border: 1px solid var(--lbt-border); border-radius: 9px; background: var(--lbt-bg); color: var(--lbt-text); font: inherit; line-height: 1.6; }
.lbt-knowledge button { font: inherit; font-size: 13px; color: var(--lbt-text); background: var(--lbt-bg); border: 1px solid var(--lbt-border); border-radius: 8px; padding: 7px 12px; cursor: pointer; }
.lbt-knowledge button[type=submit] { justify-self: end; color: white; background: var(--lbt-brand); border-color: transparent; font-weight: 650; }
.lbt-knowledge button:disabled { opacity: .5; cursor: default; }
.lbt-knowledge :is(button,textarea,summary):focus-visible { outline: 2px solid var(--lbt-brand); outline-offset: 2px; }
.lbt-knowledge details { min-width: 0; }
.lbt-knowledge-entry { border: 1px solid var(--lbt-border); border-radius: 10px; margin: 6px 0; background: var(--lbt-bg); }
.lbt-knowledge-entry[open] { padding-bottom: 10px; }
.lbt-knowledge summary { cursor: pointer; padding: 12px; line-height: 1.5; overflow-wrap: anywhere; }
.lbt-knowledge-entry > summary { font-weight: 600; }
.lbt-knowledge-entry > details { margin: 0 12px; border-top: 1px solid var(--lbt-border); }
.lbt-knowledge-entry pre { font: inherit; color: var(--lbt-sub); line-height: 1.7; margin: 0 12px 12px; }
.lbt-knowledge-entry button { margin: 0 6px 6px 0; }
.lbt-knowledge-inbox { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
` }))
