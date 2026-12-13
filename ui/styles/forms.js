// styles/forms — 表单、输入框
define('styles/forms', [], () => ({ css: `
.lbt-modal { position: fixed; inset: 0; background: rgba(0,0,0,.35); display: flex; align-items: center; justify-content: center; z-index: 60; padding: 24px; }
.lbt-modal-top { z-index: 70; }
.lbt-modal-card { width: min(460px, 94vw); background: var(--lbt-bg); border: 1px solid var(--lbt-border); border-radius: 12px; padding: 18px; display: flex; flex-direction: column; gap: 10px; box-shadow: 0 18px 50px rgba(0,0,0,.25); }
.lbt-modal-card h3 { margin: 0; font-size: 16px; }
.lbt-modal-card p { margin: 0; font-size: 13px; line-height: 1.5; }
.lbt-input { border: 1px solid var(--lbt-border); border-radius: 8px; padding: 7px 10px; background: var(--lbt-bg); color: var(--lbt-text); font: inherit; }
.lbt-input-xs { padding: 2px 6px; width: 64px; border-radius: 6px; }
.lbt-modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
.lbt-btn-sm { padding: 2px 8px; font-size: 11px; border-radius: 6px; }
.lbt-btn-primary { background: var(--lbt-brand); border-color: var(--lbt-brand); color: #fff; }
.lbt-card-title { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.lbt-card-actions { display: flex; gap: 6px; align-items: center; }
.lbt-modal-card { max-height: 88vh; overflow: auto; }
.lbt-modal-wide { width: min(780px, 96vw); }
.lbt-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
.lbt-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; min-width: 0; }
.lbt-field-label { color: var(--lbt-sub); }
.lbt-field-full { grid-column: 1 / -1; }
.lbt-brief { width: 100%; box-sizing: border-box; white-space: pre; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.6; background: var(--lbt-bg); color: var(--lbt-text); border: 1px solid var(--lbt-border); border-radius: 8px; padding: 10px; }
.lbt-sel, .lbt-textarea { border: 1px solid var(--lbt-border); border-radius: 8px; padding: 6px 8px; background: var(--lbt-bg); color: var(--lbt-text); font: inherit; font-size: 12px; }
.lbt-textarea { min-height: 62px; resize: vertical; }
.lbt-checks { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; font-size: 12px; padding: 6px 0; }
.lbt-checks label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
.lbt-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.lbt-chip { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: var(--lbt-bg-sub); border: 1px solid var(--lbt-border); color: var(--lbt-sub); }
.lbt-modal-desc { margin: 0; font-size: 12px; color: var(--lbt-sub); line-height: 1.55; }
.lbt-modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.lbt-modal-heading { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.lbt-modal-heading h3 { margin: 0; font-size: 16px; }
.lbt-modal-head-actions { display: flex; align-items: center; gap: 6px; }
.lbt-modal-body { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.lbt-modal-body p { margin: 0; font-size: 13px; line-height: 1.5; }
.lbt-detail-heading { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.lbt-icon-btn { border: 1px solid transparent; background: transparent; color: var(--lbt-mute); font-size: 18px; line-height: 1; padding: 2px 6px; border-radius: 6px; cursor: pointer; }
.lbt-icon-btn:hover:not(:disabled) { background: var(--lbt-bg-sub); color: var(--lbt-text); }
.lbt-btn-ghost { background: transparent; }
.lbt-btn-danger-ghost { color: var(--lbt-danger); border-color: color-mix(in srgb, var(--lbt-danger) 45%, transparent); background: transparent; }
.lbt-sm { font-size: 11px; }
/* Workspace and local pilot use the host's light/dark palette. */
.lbt-workspace { display: grid; gap: 14px; min-width: 0; }
.lbt-workspace .lbt-columns > * { min-width: 0; }
.lbt-pilots { container-type: inline-size; display: grid; gap: 12px; min-width: 0; }
.lbt-pilot-head, .lbt-pilot-next, .lbt-operator-ticket { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; min-width: 0; }
.lbt-pilot-head > div, .lbt-pilot-next > div { min-width: 0; }
.lbt-pilot-head h2, .lbt-pilot-head h3, .lbt-pilot-head p, .lbt-pilot-next p { margin: 0; overflow-wrap: anywhere; }
.lbt-pilot-head h2 { font-size: 20px; line-height: 1.35; font-weight: 650; }
.lbt-pilot-head h3 { font-size: 15px; line-height: 1.35; font-weight: 650; }
.lbt-pilot-head p, .lbt-pilot-next p { font-size: 12px; line-height: 1.55; color: var(--lbt-sub); margin-top: 4px; }
.lbt-pilot-hero { border: 1px solid color-mix(in srgb, var(--lbt-brand) 28%, var(--lbt-border)); border-radius: 16px; padding: clamp(12px, 3cqi, 20px); background: color-mix(in srgb, var(--lbt-brand) 7%, var(--lbt-bg)); }
.lbt-pilot-card, .lbt-operator { display: grid; gap: 14px; min-width: 0; padding: clamp(12px, 3cqi, 18px); border: 1px solid var(--lbt-border); border-radius: 14px; background: var(--lbt-bg); }
.lbt-pilot-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); margin: 0; gap: 8px; }
.lbt-pilot-metrics > div { padding: 9px 10px; background: var(--lbt-bg-sub); border-radius: 9px; min-width: 0; }
.lbt-pilot-metrics dt { font-size: 11px; color: var(--lbt-sub); }
.lbt-pilot-metrics dd { font-size: 13px; font-weight: 650; font-variant-numeric: tabular-nums; margin: 3px 0 0; overflow-wrap: anywhere; }
.lbt-pilot-next { align-items: center; border-block-start: 1px solid var(--lbt-border); padding-top: 12px; font-size: 13px; }
.lbt-pilot-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.lbt-pilot-details { min-width: 0; border-top: 1px solid var(--lbt-border); padding-top: 9px; }
.lbt-pilot-details summary { cursor: pointer; font-size: 12px; color: var(--lbt-sub); width: fit-content; min-height: 28px; display: list-item; align-content: center; }
.lbt-pilot-details summary:hover { color: var(--lbt-text); }
.lbt-pilot-details pre { max-height: 240px; overflow: auto; color: var(--lbt-sub); font-size: 11px; }
.lbt-pilot-report { display: block; box-sizing: border-box; width: 100%; margin-top: 8px; }
.lbt-pilot-error { margin: 0; overflow-wrap: anywhere; }
.lbt-operator { background: var(--lbt-bg-sub); }
.lbt-operator-form { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.lbt-operator-form :is(.lbt-input, .lbt-sel, .lbt-textarea) { box-sizing: border-box; width: 100%; min-width: 0; min-height: 36px; }
.lbt-operator-form small { color: var(--lbt-sub); font-size: 11px; }
.lbt-operator-submit { display: flex; justify-content: flex-end; }
.lbt-operator-tickets { display: grid; gap: 7px; border-top: 1px solid var(--lbt-border); padding-top: 12px; }
.lbt-operator-tickets h4, .lbt-operator-tickets p { margin: 0; font-size: 12px; }
.lbt-operator-ticket { align-items: center; padding: 8px 10px; border: 1px solid var(--lbt-border); border-radius: 9px; background: var(--lbt-bg); font-size: 12px; overflow-wrap: anywhere; }
.lbt-operator-receipt { margin: 0; padding: 8px 10px; border: 1px solid color-mix(in srgb, var(--lbt-ok) 45%, var(--lbt-border)); background: var(--lbt-bg); border-radius: 8px; font-size: 12px; overflow-wrap: anywhere; }
.lbt-collab { display: grid; gap: 10px; border-block-start: 1px solid var(--lbt-border); padding-block-start: 12px; font-size: 12px; overflow-wrap: anywhere; }
.lbt-collab :is(h4, h5, p) { margin: 0; }
.lbt-collab h4 { font-size: 14px; }
.lbt-collab-roles { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 158px), 1fr)); gap: 8px; list-style: none; margin: 0; padding: 0; }
.lbt-collab-role { display: grid; align-content: start; gap: 5px; min-width: 0; padding: 9px 10px; border: 1px solid var(--lbt-border); border-radius: 9px; background: var(--lbt-bg-sub); }
.lbt-collab-output { white-space: pre-wrap; }
.lbt-research-drafts { grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; }
.lbt-collab-events ol { padding-inline-start: 20px; margin: 4px 0 0; }
.lbt-pilots :is(button, input, select, textarea, summary):focus-visible { outline: 2px solid var(--lbt-brand); outline-offset: 2px; }
.lbt-pilots .lbt-btn { min-height: 32px; font-size: 12px; }
.lbt-pilots .lbt-btn-primary:hover:not(:disabled) { background: color-mix(in srgb, var(--lbt-brand) 86%, var(--lbt-text)); }
@container (max-width: 650px) {
  .lbt-pilot-metrics, .lbt-operator-form { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 320px) {
  .lbt-operator-form { grid-template-columns: minmax(0, 1fr); }
  .lbt-operator-submit .lbt-btn { width: 100%; }
}
` }))
