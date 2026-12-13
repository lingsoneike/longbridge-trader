define('styles/planner', [], () => ({ css: `
.lbp-card{display:flex;flex-wrap:wrap;align-items:stretch;padding:6px;border:1px solid var(--lbt-border);border-radius:10px;background:var(--lbt-bg);color:var(--lbt-text);overflow-wrap:anywhere;line-height:1.5}
.lbp-main,.lbp-side,.lbp-review,.lbp-field{display:flex;flex-direction:column;gap:14px;min-width:0}
.lbp-main,.lbp-side{padding:clamp(12px,2vw,26px)}
.lbp-main{flex:1.45 1 340px}
.lbp-main h2{margin:0;font-size:21px;line-height:1.3;font-weight:650}
.lbp-side{flex:1 1 230px;border-radius:7px;background:color-mix(in srgb,var(--lbw-accent) 6%,var(--lbt-bg))}
.lbp-side>strong{font-size:17px}
.lbp-side ol{list-style:none;margin:0;padding:0;counter-reset:step;color:var(--lbt-sub)}
.lbp-side li{display:flex;gap:10px;align-items:center;padding:10px 0}
.lbp-side li::before{counter-increment:step;content:counter(step);display:grid;place-items:center;border-radius:50%;border:1px solid currentColor;flex:none;width:24px;height:24px;font-size:12px}
.lbp-side li[aria-current]{color:var(--lbt-text);font-weight:600}
.lbp-side li[aria-current]::before{background:var(--lbw-accent);color:var(--lbw-on-accent)}
.lbp-grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(min(100%,165px),1fr))}
.lbp-choice,.lbp-card input,.lbp-card textarea{box-sizing:border-box;text-align:start;font:inherit;background:var(--lbt-bg);color:inherit;border:1px solid var(--lbt-border);border-radius:6px;padding:10px;width:100%;min-width:0}
.lbp-choice{display:grid;gap:5px;cursor:pointer;align-content:start;padding:14px}
.lbp-choice:hover{border-color:var(--lbw-accent);background:var(--lbt-bg-sub)}
.lbp-card :focus-visible{outline:2px solid var(--lbw-accent);outline-offset:2px}
.lbp-hint{color:var(--lbt-sub);font-size:13px}
.lbp-field{gap:5px;font-size:14px}
.lbp-card textarea{resize:vertical;min-height:80px}
.lbp-review,.lbp-review textarea{flex:1}
.lbp-review textarea{min-height:245px;font-size:13px}
.lbp-actions{display:flex;gap:8px;flex-wrap:wrap}
.lbp-actions:empty{display:none}
` }))
