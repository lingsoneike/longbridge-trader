define('styles/home', [], () => ({ css: `
.lbt-root.lbh-shell { container: lbh / inline-size; background: var(--dsw-alias-bg-base, var(--lbt-bg-sub)); }
.lbh-shell .lbt-page, .lbh { font-family: 'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', sans-serif; }
.lbh { box-sizing: border-box; width: 100%; max-width: 860px; margin-inline: auto; padding: clamp(16px,5cqi,48px); display: grid; gap: 16px; line-height: 1.5; font-size: 14px; overflow-wrap: anywhere; }
.lbh.lbh-detail { padding: 0; max-width: none; }
.lbh > *, .lbh-copy, .lbh-metric { min-width: 0; }
.lbh-head, .lbh-tools, .lbh-actions, .lbh-notice, .lbh h2, .lbh-heading { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.lbh-head { gap: 12px; margin-block-end: 6px; }
.lbh h1, .lbh-heading { margin: 0; font-size: 26px; font-weight: 600; letter-spacing: -.02em; }
.lbh h2 { margin: 0; font-size: 17px; font-weight: 600; }
.lbh p { margin: 5px 0 0; color: var(--lbt-sub); }
.lbh-mode { padding: 3px 9px; font-size: 12px; font-weight: 500; border-radius: 6px; background: color-mix(in srgb,var(--lbt-brand) 10%,var(--lbt-bg)); }
.lbh-mode[data-live=true] { border: 1px solid var(--lbt-danger); font-weight: 700; background: color-mix(in srgb,var(--lbt-danger) 14%,var(--lbt-bg)); }
.lbh-tools { margin-inline-start: auto; gap: 4px; }
.lbh-card, .lbh-shell .lbt-topbar, .lbh-shell .lbt-card, .lbh-shell .lbt-pilot-card { border-radius: 8px; background: var(--lbt-bg); border: 1px solid var(--lbt-border); box-shadow: 0 2px 4px color-mix(in srgb,var(--lbt-text) 4%,transparent); }
.lbh-account, .lbh-agent { padding: clamp(16px, 3.5cqi, 28px); }
.lbh-agent { display: flex; gap: 18px; background: linear-gradient(116deg,color-mix(in srgb,var(--lbt-brand) 8%,var(--lbt-bg)),var(--lbt-bg) 80%); }
.lbh-agent h2 { font-size: 21px; }
.lbh-actions { margin-top: 20px; }
.lbh-mark { display: grid; place-items: center; flex: 0 0 48px; height: 48px; border-radius: 12px; color: var(--lbt-brand); background: color-mix(in srgb,var(--lbt-brand) 12%,var(--lbt-bg)); }
.lbh-mark svg { width: 28px; height: 28px; }
.lbh-button, .lbh-shell .lbt-btn { border-radius: 5px; }
.lbh-button { font: inherit; font-size: 14px; font-weight: 500; color: var(--lbt-text); cursor: pointer; max-width: 100%; min-height: 36px; padding: 6px 14px; border: 1px solid var(--lbt-border); border-bottom-color: color-mix(in srgb,var(--lbt-text) 20%,var(--lbt-border)); background: var(--lbt-bg); display: inline-flex; justify-content: center; align-items: center; gap: 6px; transition: background-color 120ms ease, transform 120ms ease; }
.lbh-button svg { flex-shrink: 0; width: 17px; height: 17px; }
.lbh-button.lbh-primary { background: color-mix(in srgb,var(--lbt-brand) 19%,var(--lbt-bg)); border-color: color-mix(in srgb,var(--lbt-brand) 55%,var(--lbt-border)); font-weight: 600; }
.lbh-subtle, .lbh-back { background: transparent; border-color: transparent; padding-inline: 8px; }
.lbh-back { align-self: flex-start; }
.lbh-button:hover:not(:disabled) { background: color-mix(in srgb,var(--lbt-text) 7%,var(--lbt-bg)); }
.lbh-primary:hover:not(:disabled) { background: color-mix(in srgb,var(--lbt-brand) 26%,var(--lbt-bg)); }
@supports (color: contrast-color(red)) {
  .lbh-button.lbh-primary { background: var(--lbt-brand); color: contrast-color(var(--lbt-brand)); border-color: transparent; }
  .lbh-button.lbh-primary:hover:not(:disabled) { background: var(--lbt-brand); box-shadow: inset 0 0 0 1px currentColor; }
}
.lbh small { display: block; margin-top: 8px; color: var(--lbt-sub); font-size: 12px; }
.lbh-pair { overflow-wrap: anywhere; }
.lbh-pair summary { cursor: pointer; padding: 10px 0; }
.lbh-pair .lbh-button { margin: 4px 8px 4px 0; white-space: normal; }
.lbh-pair .lbh-danger { border-color: var(--lbt-danger); }
.lbh-pair .lbh-danger:hover:not(:disabled) { background: color-mix(in srgb,var(--lbt-danger) 10%,var(--lbt-bg)); }
.lbh-pair summary:focus-visible { outline: 2px solid var(--lbt-text); outline-offset: 2px; }
.lbh-button:active:not(:disabled) { transform: scale(.98); }
.lbh-button:disabled { opacity: .6; cursor: default; }
.lbh-shell button:focus-visible { outline: 2px solid var(--lbt-text); outline-offset: 3px; }
.lbh-account dl { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,220px),1fr)); gap: 20px; margin: 20px 0 0; }
.lbh-metric dt, .lbh footer, .lbh-metric dd span { color: var(--lbt-sub); font-size: 13px; font-weight: 400; }
.lbh-metric dd { margin: 4px 0 0; font-variant-numeric: tabular-nums; font-size: clamp(21px,4cqi,28px); font-weight: 600; }
.lbh-metric dd span { display: inline-block; min-width: 3em; }
.lbh footer { font-size: 12px; text-align: end; }
.lbh-notice { padding: 12px 16px; }
.lbh-notice + .lbh-notice { border-top: 1px solid var(--lbt-border); }
.lbh-notice > span { flex: 1 1 12em; }
.lbh-important { border-inline-start: 3px solid var(--lbt-warn); background: color-mix(in srgb,var(--lbt-warn) 9%,var(--lbt-bg)); border-radius: 6px; }
.lbh-important > svg { color: var(--lbt-warn); }
.lbh-request > svg { color: var(--lbt-brand); }
@container lbh (max-width: 490px) {
  .lbh { gap: 12px; }
  .lbh-head { gap: 8px; }
  .lbh h1 { font-size: 22px; }
  .lbh-mark { display: none; }
  .lbh-actions .lbh-button { flex: 1 1 auto; }
  .lbh-notice > span { flex-basis: calc(100% - 32px); }
  .lbh-notice { justify-content: flex-end; }
}
@media (prefers-reduced-motion: reduce) { .lbh-button { transition: none; } .lbh-button:active:not(:disabled) { transform: none; } }
@media (forced-colors: active) { .lbh-shell button:focus-visible { outline-color: Highlight; } .lbh-button { border-color: ButtonText; } }
` }))
