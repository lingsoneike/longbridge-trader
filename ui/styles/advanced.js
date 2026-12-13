// Advanced views share the Home canvas, Settings disclosures and the same controls.
define('styles/advanced', [], () => ({ css: `
.lba { --lbt-mute: var(--lbt-sub); font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
.lba :is(.lbt-viewbody,.lbt-overview,.lbt-manage,.lbt-workspace,.lba-header,.lba-group,.lbt-knowledge,.lbt-card-body) { min-width: 0; }
.lba :is(.lba-header,.lba-group,.lbt-knowledge,.lbt-workspace) { display: grid; grid-template-columns: minmax(0,1fr); gap: 12px; }
.lba .lba-header { gap: 6px; }
.lba-header h1:focus { outline: none; }
.lba-line,.lba-create,.lba-context { display: flex; align-items: center; justify-content: space-between; gap: 8px 14px; flex-wrap: wrap; }
.lba-line > div:first-child, .lba-context .lbt-envline { flex: 1 1 250px; min-width: 0; }
.lba-line h2,.lba-group > h2,.lba .lbt-pilot-head h2 { margin: 0; font-size: 16px; font-weight: 600; }
.lba-line p,.lba-context .lbt-envline,.lba .lbt-knowledge form > p { font-size: 13px; color: var(--lbt-sub); margin: 3px 0 0; line-height: 1.55; }
.lba-context .lbt-envline { margin: 0; }
.lba-switch > summary,.lba-secret > summary { cursor: pointer; font-weight: 500; font-size: 13px; padding: 6px 4px; border-radius: 5px; }
.lba-switch[open] { flex: 1 0 100%; min-width: 0; }
.lba-switch .lbt-segmented { gap: 4px; flex-wrap: wrap; padding: 4px; border-radius: 6px; border-color: var(--lbx-line); }
.lba-switch .lbt-seg { min-height: 34px; font-size: 13px; padding-inline: 10px; }
.lba .lbt-viewtabs { display: grid; grid-template-columns: repeat(6,minmax(0,1fr)); align-items: stretch; gap: 4px; padding: 0; }
.lba .lbt-viewtab { display: flex; align-items: center; justify-content: center; gap: 7px; padding: 10px 4px; font-size: 14px; line-height: 1.4; min-width: 0; }
.lba .lbt-viewtab svg { flex: none; width: 17px; height: 17px; }
.lba .lbt-viewtab-on svg { color: var(--lbt-brand); }
.lba .lbt-viewtab-on { background: var(--lbx-accent); }
.lba .lbt-viewtab-on::after { bottom: 1px; width: 26px; margin-inline: auto; }
.lba .lbt-viewtab:focus-visible,.lba summary:focus-visible { outline: 2px solid var(--lbt-text); outline-offset: 1px; }
.lba .lbt-overview { gap: 18px; }
.lba-snapshot { display: grid; gap: 14px; padding: clamp(14px,3cqi,24px); grid-template-columns: minmax(0,1fr); }
.lba-snapshot .lbt-summary { grid-template-columns: repeat(4,minmax(0,1fr)); gap: 16px; }
.lba-snapshot .lbt-stat { background: none; border: none; border-radius: 0; padding: 0; }
.lba-snapshot .lbt-stat-label { font-size: 13px; }
.lba-snapshot .lbt-stat-value { font-size: 18px; line-height: 1.35; }
.lba-snapshot .lbt-stat-hint,.lba .lbt-mono { font-size: 12px; }
.lba-snapshot .lbt-meter { flex: none; }
.lba-snapshot .lba-line { border-top: 1px solid var(--lbx-line); padding-top: 14px; }
.lba .lbt-attention { gap: 6px 14px; }
.lba .lbt-attention-item { border: none; padding: 4px 0; flex-wrap: wrap; border-radius: 0; font-size: 13px; background: transparent; }
.lba .lbt-attention-value { font-size: 15px; }
.lba .lbt-card,.lba .lbt-pilot-card,.lba .lbt-operator,.lba .lbt-knowledge > :is(section,div,form) { padding: clamp(14px,2.5cqi,20px); border: 1px solid var(--lbx-line); border-radius: 8px; background: var(--lbt-bg); box-shadow: 0 1px 2px color-mix(in srgb,var(--lbt-text) 5%,transparent); gap: 12px; }
.lba .lbx-content > .lbt-card { padding: 0; border: none; box-shadow: none; }
.lba .lbx-content > .lbt-card + .lbt-card { border-radius: 0; padding-top: 16px; border-top: 1px solid var(--lbx-line); }
.lba :is(.lbt-card-head,.lbt-card-actions,.lbt-modal-head,.lbt-modal-head-actions,.lbt-weights,.lbt-detail-head) { flex-wrap: wrap; align-items: center; }
.lba .lbt-card-title { display: grid; gap: 2px; }
.lba .lbt-card-head h3,.lba .lbt-knowledge h3,.lba .lbt-pilot-head h3 { margin: 0; font-size: 15px; line-height: 1.5; border: 0; padding: 0; font-weight: 600; letter-spacing: normal; }
.lba :is(.lbt-card-hint,.lbt-muted,.lbt-empty,.lbt-sm,.lbt-field,.lbt-table,.lbt-pilot-head p,.lbt-operator-ticket,.lbt-operator-receipt,.lbt-pilot-details summary,.lbt-collab,.lbt-kv,.lbt-lines,.lbt-details summary) { font-size: 13px; }
.lba .lbt-card-body > :first-child { margin-top: 0; }
.lba .lbt-card-body > :last-child { margin-bottom: 0; }
.lba .lbt-table-wrap { max-width: 100%; border-radius: 6px; }
.lba .lbt-table :is(th,td) { padding: 10px; border-color: var(--lbx-line); }
.lba .lbt-table th { white-space: nowrap; font-size: 12px; }
.lba .lbt-table th.lbt-num { text-align: right; }
.lba .lbt-table tr:last-child td { border-bottom: 0; }
.lba .lbt-table tbody tr:hover td { background: var(--lbx-hover); }
.lba .lbt-table-wrap:has(.lbt-tr-empty) { max-height: none; }
.lba .lbt-table:has(.lbt-tr-empty) thead { display: none; }
.lba .lbt-tr-empty td,.lba-empty { white-space: normal; padding: 16px; border-radius: 6px; margin: 0; text-align: center; color: var(--lbt-sub); background: var(--lbt-bg-sub); }
.lba .lbt-pilot-hero { padding: 0; border: none; border-radius: 0; background: transparent; align-items: center; }
.lba .lbt-badge { font-size: 12px; border-radius: 5px; padding: 3px 8px; white-space: normal; }
.lba .lbt-knowledge { width: 100%; margin: 0; }
.lba .lbt-knowledge-inbox h3 { margin-inline-end: auto; }
.lba .lbt-knowledge-entry { border-radius: 6px; border-color: var(--lbx-line); }
.lba .lbt-knowledge-entry:last-child { margin-bottom: 0; }
.lba .lbt-operator-form { gap: 14px; margin-top: 8px; }
.lba .lbt-row-actions { align-items: center; gap: 8px; }
.lba-create { padding: 14px 18px; }
.lba-create label { min-width: 0; flex: 1 1 200px; }
.lba-create select { flex: 1 1 160px; }
.lba-managed .lbx-manual { margin-inline: 18px; }
.lba-managed .lbx-manual summary { font-weight: 500; font-size: 13px; }
.lba-managed .lbt-mono { margin-inline-start: 10px; }
.lba-managed .lbx-values dd { min-width: 0; }
.lba-managed .lbt-row-actions { justify-content: flex-end; }
.lba-managed .lbt-row-actions .lbt-muted { flex-basis: 100%; text-align: end; }
.lba :is(.lbt-btn,.lbt-knowledge button) { max-width: 100%; font-size: 13px; font-weight: 500; line-height: 1.45; border-radius: 5px; padding: 6px 12px; min-height: 34px; }
.lba :is(.lbt-input,.lbt-sel,.lbt-textarea,.lbt-knowledge textarea) { max-width: 100%; box-sizing: border-box; border-radius: 5px; border-bottom-color: var(--lbt-sub); min-height: 34px; font-size: 13px; }
.lba :is(.lbt-input,.lbt-sel,.lbt-textarea,.lbt-knowledge textarea):focus-visible { border-bottom-color: var(--lbt-brand); box-shadow: inset 0 -1px var(--lbt-brand); }
.lba .lbt-modal { padding: 14px; }
.lba .lbt-modal-card { background: var(--dsw-alias-bg-overlay,var(--lbt-bg)); box-sizing: border-box; max-width: 100%; gap: 16px; padding: clamp(16px,4cqi,26px); border-radius: 8px; box-shadow: 0 12px 40px color-mix(in srgb,var(--lbt-text) 16%,transparent); }
.lba .lbt-modal-card > * { flex-shrink: 0; }
.lba .lbt-modal-head h3 { font-size: 18px; font-weight: 600; }
.lba .lbt-modal-actions { border-top: 1px solid var(--lbx-line); padding-top: 16px; }
.lba .lbt-icon-btn { min-width: 32px; min-height: 32px; }
@supports (color: contrast-color(red)) {
  .lba :is(.lbt-btn-primary,.lbt-knowledge button[type=submit]) { color: contrast-color(var(--lbt-brand)); background: var(--lbt-brand); }
  .lba .lbt-btn-danger { color: contrast-color(var(--lbt-danger)); background: var(--lbt-danger); }
  .lba :is(.lbt-btn-primary,.lbt-btn-danger,.lbt-knowledge button[type=submit]):hover:not(:disabled) { box-shadow: inset 0 0 0 1px currentColor; }
}
@container lbh (max-width: 740px) {
  .lba .lbt-viewtabs { grid-template-columns: repeat(3,minmax(0,1fr)); border: none; }
  .lba-snapshot .lbt-summary { grid-template-columns: repeat(2,minmax(0,1fr)); }
  .lba .lbt-columns { grid-template-columns: minmax(0,1fr); }
  .lba-managed .lbt-row-actions { flex-basis: 100%; }
  .lba .lbt-plist-row { flex-wrap: wrap; }
  .lba .lbt-plist-main { flex-basis: 100%; }
}
@container lbh (max-width: 420px) {
  .lba .lbt-viewtab { flex-direction: column; font-size: 13px; gap: 4px; }
  .lba .lba-switch .lbt-seg { flex: 1 1 100%; }
  .lba-managed .lbx-manual { margin-inline: 12px; }
  .lba .lbt-form,.lba .lbt-grid,.lba .lbt-two { grid-template-columns: minmax(0,1fr); }
  .lba .lbt-operator-form { grid-template-columns: minmax(0,1fr); }
  .lba .lbt-modal-actions > button { flex: 1 1 auto; }
}
@container lbh (max-width: 320px) {
  .lba-snapshot .lbt-summary { grid-template-columns: minmax(0,1fr); }
  .lba .lbt-viewtabs { grid-template-columns: repeat(2,minmax(0,1fr)); }
}
` }))
