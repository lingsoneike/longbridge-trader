// styles/dashboard — 数字卡、关注条、额度条
define('styles/dashboard', [], () => ({ css: `
.lbt-detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.lbt-subhead { margin: 2px 0; font-size: 12px; font-weight: 600; }
.lbt-lines { margin: 0; padding-left: 18px; font-size: 12px; line-height: 1.7; color: var(--lbt-sub); }
.lbt-hr { border: 0; border-top: 1px solid var(--lbt-border); margin: 4px 0; width: 100%; }
.lbt-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; }
.lbt-stat { border: 1px solid var(--lbt-border); border-radius: 10px; background: var(--lbt-bg-sub); padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.lbt-stat-label { color: var(--lbt-mute); font-size: 11px; }
.lbt-stat-value { font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.lbt-stat-hint { color: var(--lbt-mute); font-size: 11px; }
.lbt-stat-line { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--lbt-sub); font-variant-numeric: tabular-nums; }
.lbt-stat-line > span:first-child { min-width: 92px; }
.lbt-meter { display: inline-block; flex: 1 1 auto; min-width: 44px; height: 6px; border-radius: 999px; background: color-mix(in srgb, var(--lbt-border) 65%, transparent); overflow: hidden; }
.lbt-meter-fill { display: block; height: 100%; border-radius: 999px; background: var(--lbt-ok); transition: width .2s ease; }
.lbt-meter-fill.lbt-meter-warn { background: var(--lbt-warn); }
.lbt-meter-fill.lbt-meter-danger { background: var(--lbt-danger); }
.lbt-cell-meter { display: flex; align-items: center; justify-content: flex-end; gap: 6px; }
.lbt-cell-meter .lbt-meter { max-width: 64px; flex: 0 1 64px; }
.lbt-viewtabs { display: flex; gap: 6px; border-bottom: 1px solid var(--lbt-border); padding-bottom: 6px; }
.lbt-viewtab { border: 0; background: transparent; color: var(--lbt-sub); font: inherit; padding: 5px 10px; border-radius: 8px; cursor: pointer; }
.lbt-viewtab:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.04)); }
.lbt-viewtab-on { background: var(--lbt-bg-sub); color: var(--lbt-text); font-weight: 600; }
.lbt-viewbody, .lbt-manage { display: flex; flex-direction: column; gap: 12px; }
.lbt-row-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.lbt-inline-form { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
/* 关注条：首屏就能看到「有几件事在等你」 */
.lbt-attention { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; }
.lbt-attention-item { display: flex; align-items: baseline; gap: 6px; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--lbt-border); background: var(--lbt-bg-sub); font-size: 11px; color: var(--lbt-sub); }
.lbt-attention-value { font-size: 13px; color: var(--lbt-text); font-variant-numeric: tabular-nums; }
.lbt-tone-warn { border-color: color-mix(in srgb, var(--lbt-warn) 45%, transparent); }
.lbt-tone-warn .lbt-attention-value { color: var(--lbt-warn); }
.lbt-tone-danger { border-color: color-mix(in srgb, var(--lbt-danger) 45%, transparent); }
.lbt-tone-danger .lbt-attention-value { color: var(--lbt-danger); }
.lbt-summary .lbt-meter { margin-top: 2px; }
.lbt-stat-up .lbt-stat-value { color: var(--lbt-danger); }
.lbt-stat-down .lbt-stat-value { color: var(--lbt-ok); }
` }))
