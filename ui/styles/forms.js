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
` }))
