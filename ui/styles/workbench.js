define('styles/workbench', [], () => ({css:`
.lbw-frame {
  --lbw-accent: color-mix(in srgb, color-mix(in srgb,var(--lbt-brand) 38%,var(--lbt-ok)) 62%,var(--lbt-text));
  --lbw-on-accent: var(--lbt-bg);
  --lbw-ink: color-mix(in srgb, var(--lbt-text) 88%,var(--lbt-brand));
  --lbw-nav-text:var(--lbt-bg);
  --lbw-tint: color-mix(in srgb,var(--lbw-accent) 8%,var(--lbt-bg));
  display:grid;grid-template-columns:clamp(166px,17cqi,224px) minmax(0,1fr);min-height:100%;align-items:start;
  font: 14px/1.55 'Segoe UI Variable Text','Segoe UI','Microsoft YaHei UI',sans-serif;overflow-wrap:anywhere;
}
.lbw-nav { position:sticky;top:0;display:flex;flex-direction:column;gap:6px;min-height:100%;align-self:stretch;background:var(--lbw-ink);color:var(--lbw-nav-text);padding:20px 12px;box-sizing:border-box; }
.lbw-nav button,.lbw-brand { display:flex;align-items:center;text-align:start;gap:12px;border:none;background:none;color:inherit;font:inherit;border-radius:5px;padding:12px 14px;cursor:pointer; }
.lbw-brand { font-size:18px;font-weight:650;padding-bottom:28px;cursor:default; }
.lbw-nav button:last-child { margin-top:20px;border-top:1px solid color-mix(in srgb,currentColor 18%,transparent); }
.lbw-nav button:hover,.lbw-nav button[aria-current] { background:color-mix(in srgb,currentColor 11%,transparent); }
.lbw-nav button[aria-current] { box-shadow:inset 3px 0 color-mix(in srgb,var(--lbt-ok) 65%,currentColor);font-weight:650; }
.lbw-nav button:focus-visible { outline-color:currentColor; }
.lbw-badge { margin-inline-start:auto;background:var(--lbw-nav-text);color:var(--lbw-ink);font-size:12px;padding:0 6px;border-radius:8px; }
.lbw-body,.lbw-copy,.lbw-content>*,.lbw-stats>* { min-width:0; }
.lbw-bar,.lbw-line,.lbw-actions,.lbw-progress,.lbw-task,.lbw-row { display:flex;align-items:center;gap:10px;flex-wrap:wrap; }
.lbw-bar { padding:14px clamp(14px,3cqi,40px);background:var(--lbt-bg);border-bottom:1px solid var(--lbt-border); }
.lbw-bar[data-live=true] { border-top:4px solid var(--lbt-danger);background:color-mix(in srgb,var(--lbt-danger) 10%,var(--lbt-bg)); }
.lbw-bar[data-live=true] strong { color:var(--lbt-danger); }
.lbw-spacer {flex:1}
.lbw-content { max-width:1080px;margin:auto;padding:clamp(16px,3cqi,40px);display:grid;grid-template-columns:minmax(0,1fr);gap:20px; }
.lbw-line,.lbw-task { justify-content:space-between; }
.lbw-work h1,.lbw-work h2 { margin:0;line-height:1.32;font-weight:620; }
.lbw-work h1 { font-size:clamp(22px,3cqi,30px);letter-spacing:-.02em;outline:none; }
.lbw-work h2 { font-size:18px; }
.lbw-work .lbp-main h2,.lbw-task h2 { font-size:21px; }
.lbw-work p { margin:5px 0 0;color:var(--lbt-sub); }
.lbw-work small,.lbw-work time,.lbw-bar span { font-size:13px;color:var(--lbt-sub);font-weight:400; }
.lbw-btn,.lbw-row,.lbw-stats button { cursor:pointer;text-align:start;font:inherit;color:inherit;background:var(--lbt-bg);border:0;min-height:36px; }
.lbw-btn { display:inline-flex;align-items:center;justify-content:center;border-radius:5px;padding:7px 14px;border:1px solid var(--lbt-border);font-weight:500; }
.lbw-btn svg { width:17px;height:17px; }
.lbw-period .lbw-btn[aria-pressed=true] { background:var(--lbw-accent);color:var(--lbw-on-accent);border-color:transparent; }
.lbw-period .lbw-realized strong { font-size:1.35em;font-variant-numeric:tabular-nums; }
.lbw-period ul { padding:0;list-style:none;margin:0; }
.lbw-period li { border-top:1px solid var(--lbt-border);padding-block:12px;overflow-wrap:anywhere; }
.lbw-period small { color:var(--lbt-sub); }
.lbw-btn:hover,.lbw-row:hover,.lbw-stats button:hover { background:var(--lbw-tint); }
.lbw-btn.lbw-primary { padding:10px 20px;background:var(--lbw-accent);border-color:transparent;color:var(--lbw-on-accent);font-weight:600; }
.lbw-btn.lbw-primary:hover { background:color-mix(in srgb,var(--lbw-accent) 80%,var(--lbt-text)); }
.lbw-frame button:disabled { opacity:.58;cursor:default; }
.lbw-stats,.lbw-box,.lbw-task,.lbw-tools { background:var(--lbt-bg);border:1px solid var(--lbt-border);border-radius:8px; }
.lbw-stats { display:grid;grid-template-columns: minmax(0,1.5fr) repeat(2,minmax(0,1fr));padding:16px 0; }
.lbw-stats button { padding:0 clamp(14px,2cqi,24px);display:flex;flex-direction:column;gap:6px; }
.lbw-stats button+button { border-inline-start:1px solid var(--lbt-border); }
.lbw-stats button>span { color:var(--lbt-sub);display:flex;align-items:center;gap:4px; }
.lbw-stats svg { width:14px;height:14px; }
.lbw-stats strong { font-size:clamp(20px,2.6cqi,28px);font-weight:610;line-height:1.32;max-width:100%;font-variant-numeric:tabular-nums; }
.lbw-stats strong span { display:block; }
.lbw-stats strong span+span { font-size:17px; }
.lbw-box,.lbw-task { padding:clamp(16px,2.6cqi,26px); }
.lbw-task {border-inline-start:4px solid var(--lbw-accent); }
.lbw-task.lbw-warning { border-inline-start-color:var(--lbt-warn);background:color-mix(in srgb,var(--lbt-warn) 6%,var(--lbt-bg)); }
.lbw-decision {display:grid;gap:10px;border-left:4px solid var(--lbw-accent);}
.lbw-decision h2,.lbw-decision p {margin:0;}
.lbw-decision small,.lbw-decision p {color:var(--lbt-sub);}
.lbw-frame :is(button,summary,select):focus-visible {outline:2px solid currentColor;outline-offset:3px;}
.lbw-copy {flex:1 1 290px;}
.lbw-copy small,.lbw-row small {display:block;}
.lbw-copy>strong {display:block;margin-top:9px;font-variant-numeric:tabular-nums;}
.lbw-box>.lbw-actions,.lbw-progress,.lbw-box>div+div {margin-top:14px;}
.lbw-progress progress {accent-color:var(--lbw-accent);max-width:80%;}
.lbw-row { width:100%;padding:12px 0;border-top:1px solid var(--lbt-border);margin-top:10px; }
.lbw-row>span {flex:1 1 180px;}
.lbw-tools summary { cursor:pointer;padding:13px 18px; }
.lbw-tools summary:focus-visible { outline:2px solid var(--lbt-text); }
.lbw-tools .lbw-actions {padding:0 18px 16px;}
.lbw-checks>p,.lbw-checks>div {padding:0 18px 10px;overflow-wrap:anywhere;}
.lbw-checks strong,.lbw-checks [role=alert] {color:var(--lbt-text);}
.lbw-trial>p,.lbw-trial>div:not(.lbw-actions) {padding:0 18px 12px;overflow-wrap:anywhere;}
.lbw-trial>p:empty {display:none;}
.lbw-trial>div .lbw-actions {padding:10px 0;}
.lbw-frame .lbt-page {box-sizing:border-box;width:100%;}
.lbw-frame .lbt-page .lbt-btn-primary {background:var(--lbw-accent);color:var(--lbw-on-accent);}
@supports (color: oklch(from currentColor l c h)) {
  .lbw-frame { --lbw-ink:oklch(from var(--lbt-brand) .245 min(c,.055) h); --lbw-nav-text:oklch(from var(--lbt-bg) .98 min(c,.012) h); }
}
@container lbh (max-width: 900px) {
  .lbw-frame {display:block;}
  .lbw-nav {min-height:0;position:static;flex-direction:row;flex-wrap:wrap;gap:3px;padding:6px;}
  .lbw-nav button {padding:9px;gap:5px;}
  .lbw-nav button:last-child {margin:0;border:0;}
  .lbw-brand {display:none;}
  .lbw-nav button[aria-current] {box-shadow:inset 0 -3px currentColor;}
}
@container lbh (max-width: 590px) {
  .lbw-nav button svg {display:none;}
  .lbw-nav button {padding:9px 6px;flex:1 0 auto;justify-content:center;font-size:13px;}
  .lbw-content {gap:12px;padding:12px;}
  .lbw-stats {grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;padding:12px 0;}
  .lbw-stats button:first-child {grid-column:1/-1;border-bottom:1px solid var(--lbt-border);padding-bottom:10px;}
  .lbw-stats button:nth-child(2) {border:0;}
  .lbw-task .lbw-actions,.lbw-task .lbw-primary {width:100%;}
  .lbw-bar {gap:6px;}
  .lbw-bar time {font-size:12px;}
}
@media (forced-colors:active) { .lbw-nav button[aria-current],.lbw-btn.lbw-primary {outline:2px solid Highlight;} }
` }))
