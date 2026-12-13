define('styles/options', [], () => ({ css: `
.lbh-shell { --lbx-line: var(--dsw-alias-border-l1, var(--lbt-border)); --lbx-hover: color-mix(in srgb,var(--lbt-text) 4%,var(--lbt-bg)); --lbx-accent: color-mix(in srgb,var(--lbt-brand) 9%,var(--lbt-bg)); }
.lbh-shell .lbx-page { max-width: 860px; box-sizing: border-box; padding: clamp(16px, 5cqi, 48px); gap: 18px; }
.lbx-toggle svg:first-child { stroke-width: 3.5; }
.lbx-toggle svg:last-child { width: 14px; }
.lbx-toggle[aria-expanded=true] { background: var(--lbx-accent); border-color: color-mix(in srgb,var(--lbt-brand) 40%,var(--lbt-border)); }
.lbx-toggle[aria-expanded=true] svg:last-child { transform: rotate(180deg); }
.lbx-menu, .lbx-settings { display: grid; gap: 20px; grid-template-columns: minmax(0,1fr); font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
.lbx-menu { align-items: start; margin-bottom: 4px; }
.lbx-menu section, .lbx-settings section { min-width: 0; display: grid; gap: 5px; grid-template-columns: minmax(0,1fr); }
.lbh .lbx-menu h2, .lbx-settings h2 { font-size: 14px; font-weight: 600; margin: 0 0 4px 2px; color: var(--lbt-text); }
.lbx-stack, .lbx-item { border: 1px solid var(--lbx-line); background: var(--lbt-bg); box-shadow: 0 1px 2px color-mix(in srgb,var(--lbt-text) 5%,transparent); border-radius: 8px; min-width: 0; }
.lbx-row { appearance: none; box-sizing: border-box; width: 100%; display: flex; align-items: center; gap: 14px; min-height: 68px; background: transparent; color: var(--lbt-text); border: none; padding: 13px 18px; text-align: start; font: inherit; line-height: 1.45; cursor: pointer; list-style: none; border-radius: 7px; overflow-wrap: anywhere; }
.lbx-row::-webkit-details-marker { display: none; }
.lbx-row.lbx-plain { flex-wrap: wrap; cursor: default; }
.lbx-stack .lbx-row:not(:last-child), .lbx-item[open] > summary { border-end-start-radius: 0; border-end-end-radius: 0; }
.lbx-stack .lbx-row + .lbx-row { border-top: 1px solid var(--lbx-line); border-start-start-radius: 0; border-start-end-radius: 0; }
.lbx-row:not(.lbx-plain):hover { background: var(--lbx-hover); }
.lbx-row:not(.lbx-plain):active, .lbx-item[open] > .lbx-row { background: var(--lbx-accent); }
.lbx-symbol, .lbx-arrow { flex: none; display: grid; place-items: center; }
.lbx-symbol { width: 26px; color: var(--lbt-brand); }
.lbx-menu .lbx-symbol { width: 34px; height: 34px; border-radius: 8px; background: var(--lbx-accent); }
.lbx-menu .lbx-symbol svg { width: 20px; height: 20px; }
.lbx-arrow { color: var(--lbt-sub); }
.lbx-arrow svg { width: 16px; height: 16px; }
.lbx-item .lbx-arrow { transform: rotate(90deg); }
.lbx-item[open] > .lbx-row .lbx-arrow { transform: rotate(-90deg); }
.lbx-text { display: grid; gap: 2px; flex: 1 1 0; min-width: 0; }
.lbx-plain .lbx-text, .lbx-plan .lbx-text { flex-basis: 180px; }
.lbx-text strong, .lbx-settings h3, .lbx-balance strong { font-weight: 600; }
.lbx-text > span, .lbx-settings .lbt-envline, .lbx-settings .lbt-field-hint, .lbx-content p { margin: 0; color: var(--lbt-sub); font-size: 13px; line-height: 1.5; }
.lbx-settings .lbt-envline { flex: none; }
.lbx-settings :is(.lbt-segmented,.lbt-topbar-actions) { max-width: 100%; }
.lbx-settings .lbt-segmented { background: var(--lbt-bg-sub); gap: 4px; border-radius: 6px; }
.lbx-settings .lbt-seg { padding: 6px 10px; border-radius: 4px; font-size: 13px; }
.lbx-settings .lbt-seg-locked { color: var(--lbt-sub); }
.lbx-settings .lbt-seg-on { box-shadow: inset 0 -2px var(--lbt-mode-accent); background: var(--lbt-bg); }
.lbx-settings .lbt-seg-on:before { display: none; }
.lbx-settings .lbt-btn { font-size: 13px; min-height: 34px; }
.lbx-content { display: grid; grid-template-columns: minmax(0,1fr); gap: 16px; border-top: 1px solid var(--lbx-line); padding: 18px clamp(14px, 3cqi, 26px); }
.lbx-content h3 { font-size: 14px; margin: 0; border-top: 1px solid var(--lbx-line); padding-top: 16px; }
.lbx-content .lbt-form { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 16px; }
.lbx-content .lbt-field, .lbx-change label { gap: 6px; font-size: 14px; }
.lbx-content .lbt-field-label { color: var(--lbt-text); }
.lbx-content :is(.lbt-input,.lbt-textarea) { width: 100%; box-sizing: border-box; min-width: 0; font: inherit; border-radius: 5px; border-bottom-color: var(--lbt-sub); accent-color: var(--lbt-brand); min-height: 36px; }
.lbx-content input[type=range] { padding: 0; border: none; cursor: pointer; min-height: 24px; }
.lbx-content :is(.lbt-input,.lbt-textarea):focus-visible, .lbx-item > summary:focus-visible, .lbh-shell .lbx-row:focus-visible { outline: 2px solid var(--lbt-text); outline-offset: 2px; position: relative; }
.lbx-content .lbt-error, .lbx-content .lbt-ok { color: var(--lbt-text); padding-inline-start: 10px; border-inline-start: 3px solid var(--lbt-danger); }
.lbx-content .lbt-ok { border-color: var(--lbt-ok); }
.lbx-values { display: grid; margin: 0; }
.lbx-values > div, .lbx-balance, .lbx-plan, .lbx-end, .lbx-change, .lbx-change label { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; justify-content: space-between; font-variant-numeric: tabular-nums; }
.lbx-values > div { padding: 10px 0; }
.lbx-values > div:first-child { padding-top: 0; }
.lbx-values > div:last-child { padding-bottom: 0; }
.lbx-values > div + div, .lbx-plan + .lbx-plan { border-top: 1px solid var(--lbx-line); }
.lbx-values dt, .lbx-change label { font-size: 13px; color: var(--lbt-sub); }
.lbx-values dd { margin: 0; }
.lbx-plan + .lbx-plan { padding-top: 16px; }
.lbx-change .lbt-input { width: 6em; color: var(--lbt-text); }
.lbx-end { justify-content: flex-end; }
.lbx-settings .lbx-tip { font-size: 13px; margin: -4px 2px 6px; color: var(--lbt-sub); }
.lbx-full { flex-basis: 100%; }
.lbx-manual { border-top: 1px solid var(--lbx-line); }
.lbx-manual > summary { padding: 12px 2px; font-weight: 600; cursor: pointer; }
.lbx-plan-info { font-size: 13px; color: var(--lbt-sub); }
.lbx-plan-info > summary { cursor: pointer; padding-block: 5px; }
.lbx-manual > summary:focus-visible, .lbx-plan-info > summary:focus-visible { outline: 2px solid var(--lbt-text); outline-offset: 2px; }
.lbx-manual > :not(summary) { margin-block: 12px; }
.lbx-advice { display: flex; align-items: center; gap: 8px 14px; flex-wrap: wrap; }
.lbx-balance { position: relative; gap: 8px; font-size: 16px; }
.lbx-balance:after { content: ''; width: 100%; height: 6px; border-radius: 4px; background: linear-gradient(to right, var(--lbt-brand) var(--lbx-split), color-mix(in srgb,var(--lbt-brand) 14%,var(--lbt-bg-sub)) var(--lbx-split)); }
.lbx-page > .lbh-heading:focus { outline: none; }
.lbx-advanced .lbt-viewtabs { flex-wrap: wrap; gap: 4px; padding: 0 0 4px; border-color: var(--lbx-line); }
.lbx-advanced .lbt-viewtab { padding: 10px 14px; position: relative; font-size: 14px; border-radius: 5px; }
.lbx-advanced .lbt-viewtab:hover { background: var(--lbx-hover); }
.lbx-advanced .lbt-viewtab-on { background: transparent; }
.lbx-advanced .lbt-viewtab-on::after { content: ''; position: absolute; bottom: 0; inset-inline: 14px; height: 3px; border-radius: 3px; background: var(--lbt-brand); }
@container lbh (min-width: 730px) {
  .lbx-menu { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 14px; }
  .lbx-menu .lbx-row { min-height: 82px; padding: 12px 14px; gap: 12px; }
}
@container lbh (max-width: 610px) {
  .lbx-row { gap: 10px; padding: 12px; }
  .lbx-content .lbt-form { grid-template-columns: minmax(0,1fr); }
  .lbx-plain .lbx-text { flex-basis: calc(100% - 36px); }
  .lbx-settings .lbt-segmented { width: 100%; }
  .lbx-settings .lbt-seg { flex: 1 1 auto; justify-content: center; }
  .lbx-advanced .lbt-viewtab { padding: 9px 10px; }
}
@media (forced-colors: active) {
  .lbx-row:focus-visible { outline-color: Highlight; }
  .lbx-advanced .lbt-viewtab-on, .lbx-settings .lbt-seg-on { text-decoration: underline; }
}
` }))
