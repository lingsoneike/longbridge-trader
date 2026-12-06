// styles/base — 变量、页面骨架、顶栏、横幅、标签页
define('styles/base', [], () => ({ css: `
.lbt-root { --lbt-bg: var(--dsw-alias-bg-layer-1, #fff); --lbt-bg-sub: var(--dsw-alias-bg-layer-2, #f6f7f9); --lbt-border: var(--dsw-alias-border-l2, #e3e5e8); --lbt-text: var(--dsw-alias-label-primary, #1b1d21); --lbt-sub: var(--dsw-alias-label-secondary, #5b6270); --lbt-mute: var(--dsw-alias-label-tertiary, #8b93a1); --lbt-brand: var(--dsw-alias-brand-primary, #4d6bfe); --lbt-danger: var(--dsw-alias-state-error-primary, #d93838); --lbt-ok: var(--dsw-alias-state-success-primary, #1a9e5c); --lbt-warn: var(--dsw-alias-state-warn-primary, #d98324); color: var(--lbt-text); font: inherit; height: 100%; overflow: auto; background: var(--lbt-bg); }
.lbt-page { padding: 16px 20px 40px; display: flex; flex-direction: column; gap: 12px; max-width: 1180px; margin: 0 auto; }
.lbt-title { margin: 0; font-size: 22px; font-weight: 650; line-height: 1.25; }
.lbt-badges { display: flex; gap: 6px; flex-wrap: wrap; }
.lbt-badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--lbt-border); color: var(--lbt-sub); background: var(--lbt-bg-sub); white-space: nowrap; }
.lbt-badge-ok { color: var(--lbt-ok); border-color: color-mix(in srgb, var(--lbt-ok) 40%, transparent); }
.lbt-badge-warn { color: var(--lbt-warn); border-color: color-mix(in srgb, var(--lbt-warn) 40%, transparent); }
.lbt-badge-danger { color: var(--lbt-danger); border-color: color-mix(in srgb, var(--lbt-danger) 45%, transparent); }
.lbt-topbar { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding: 12px 14px; border: 1px solid var(--lbt-border); border-radius: 12px; background: var(--lbt-bg-sub); }
.lbt-topbar-main, .lbt-topbar-mode { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; min-width: 0; }
.lbt-topbar-main { justify-content: space-between; }
.lbt-title-block { min-width: 0; flex: 1 1 13rem; }
.lbt-topbar-source { color: var(--lbt-sub); font-size: 12px; line-height: 1.4; margin: 3px 0 0; overflow-wrap: anywhere; }
.lbt-topbar-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }
.lbt-topbar-actions .lbt-btn { min-height: 32px; padding: 5px 10px; font-size: 12px; line-height: 1.35; }
.lbt-topbar-actions .lbt-topbar-refresh { border-color: color-mix(in srgb, var(--lbt-brand) 45%, var(--lbt-border)); font-weight: 600; }
.lbt-topbar-actions .lbt-btn[aria-pressed='true']::before { content: ''; display: inline-block; width: .42em; height: .42em; margin-inline-end: .45em; border-radius: 50%; vertical-align: .12em; background: var(--lbt-ok); }
.lbt-topbar-mode { border-top: 1px solid var(--lbt-border); padding-block-start: 10px; }
.lbt-segmented { display: inline-flex; flex-wrap: wrap; gap: 2px; max-width: 100%; min-width: 0; padding: 3px; box-sizing: border-box; border: 1px solid var(--lbt-border); border-radius: 9px; background: var(--lbt-bg); }
.lbt-seg { --lbt-mode-accent: var(--lbt-brand); display: inline-flex; align-items: center; flex-wrap: wrap; gap: 4px; min-height: 28px; max-width: 100%; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--lbt-sub); padding: 3px 7px; font: inherit; font-size: 12px; line-height: 1.35; text-align: start; cursor: pointer; }
.lbt-seg:disabled { cursor: default; }
.lbt-seg:hover:not(:disabled) { color: var(--lbt-text); background: var(--dsw-alias-interactive-bg-hover, var(--lbt-bg-sub)); }
.lbt-seg:focus-visible, .lbt-topbar-actions .lbt-btn:focus-visible { outline: 2px solid var(--lbt-brand); outline-offset: 2px; }
.lbt-seg-live { --lbt-mode-accent: var(--lbt-danger); }
.lbt-seg-on { border-color: color-mix(in srgb, var(--lbt-mode-accent) 38%, var(--lbt-border)); background: color-mix(in srgb, var(--lbt-mode-accent) 12%, var(--lbt-bg)); color: var(--lbt-text); font-weight: 600; }
.lbt-seg-on::before { content: ''; width: .42em; height: .42em; border-radius: 50%; background: var(--lbt-mode-accent); }
.lbt-seg-note { font-size: 11px; font-weight: 400; color: var(--lbt-sub); }
.lbt-seg-locked { color: var(--lbt-mute); }
.lbt-seg-locked .lbt-seg-note { color: inherit; }
.lbt-btn { border: 1px solid var(--lbt-border); background: var(--lbt-bg); color: var(--lbt-text); padding: 5px 12px; border-radius: 8px; font: inherit; cursor: pointer; }
.lbt-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.04)); }
.lbt-btn:disabled { opacity: .55; cursor: default; }
.lbt-btn-danger { background: var(--lbt-danger); border-color: var(--lbt-danger); color: #fff; }
.lbt-banner { padding: 8px 12px; line-height: 1.5; border-radius: 8px; border: 1px solid var(--lbt-border); background: var(--lbt-bg-sub); font-size: 13px; overflow-wrap: anywhere; }
.lbt-warn { color: var(--lbt-warn); }
.lbt-error { color: var(--lbt-danger); }
.lbt-banners { display: flex; flex-direction: column; gap: 6px; }
.lbt-banner.lbt-warn, .lbt-banner.lbt-error { color: var(--lbt-text); border-inline-start: 3px solid var(--lbt-banner-accent); background: color-mix(in srgb, var(--lbt-banner-accent) 7%, var(--lbt-bg-sub)); }
.lbt-banner.lbt-warn { --lbt-banner-accent: var(--lbt-warn); }
.lbt-banner.lbt-error { --lbt-banner-accent: var(--lbt-danger); }
.lbt-envline { flex: 1 1 18rem; min-width: 0; margin: 0; font-size: 12px; line-height: 1.5; color: var(--lbt-sub); overflow-wrap: anywhere; }
@media (max-width: 560px) {
  .lbt-page { padding-inline: 12px; }
  .lbt-topbar { padding-inline: 10px; }
}
` }))
