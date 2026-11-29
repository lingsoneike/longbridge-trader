// styles/base — 变量、页面骨架、顶栏、横幅、标签页
define('styles/base', [], () => ({ css: `
.lbt-root { --lbt-bg: var(--dsw-alias-bg-layer-1, #fff); --lbt-bg-sub: var(--dsw-alias-bg-layer-2, #f6f7f9); --lbt-border: var(--dsw-alias-border-l2, #e3e5e8); --lbt-text: var(--dsw-alias-label-primary, #1b1d21); --lbt-sub: var(--dsw-alias-label-secondary, #5b6270); --lbt-mute: var(--dsw-alias-label-tertiary, #8b93a1); --lbt-brand: var(--dsw-alias-brand-primary, #4d6bfe); --lbt-danger: var(--dsw-alias-state-error-primary, #d93838); --lbt-ok: var(--dsw-alias-state-success-primary, #1a9e5c); --lbt-warn: var(--dsw-alias-state-warn-primary, #d98324); color: var(--lbt-text); font: inherit; height: 100%; overflow: auto; background: var(--lbt-bg); }
.lbt-page { padding: 16px 20px 40px; display: flex; flex-direction: column; gap: 12px; max-width: 1180px; margin: 0 auto; }
.lbt-title { font-size: 20px; font-weight: 600; margin: 0 0 6px; }
.lbt-badges { display: flex; gap: 6px; flex-wrap: wrap; }
.lbt-badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--lbt-border); color: var(--lbt-sub); background: var(--lbt-bg-sub); white-space: nowrap; }
.lbt-badge-ok { color: var(--lbt-ok); border-color: color-mix(in srgb, var(--lbt-ok) 40%, transparent); }
.lbt-badge-warn { color: var(--lbt-warn); border-color: color-mix(in srgb, var(--lbt-warn) 40%, transparent); }
.lbt-badge-danger { color: var(--lbt-danger); border-color: color-mix(in srgb, var(--lbt-danger) 45%, transparent); }
.lbt-topbar { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; min-width: 0; }
.lbt-title-block { min-width: 0; }
.lbt-topbar-actions { display: flex; align-items: center; flex-wrap: wrap; justify-content: flex-end; row-gap: 6px; gap: 8px; flex: 1 1 100%; min-width: 0; }
.lbt-segmented { display: inline-flex; border: 1px solid var(--lbt-border); border-radius: 8px; overflow: hidden; background: var(--lbt-bg-sub); max-width: 100%; }
.lbt-seg { border: 0; background: transparent; color: var(--lbt-sub); padding: 5px 10px; font: inherit; cursor: pointer; white-space: nowrap; }
.lbt-seg:disabled { cursor: default; }
.lbt-seg-on { background: var(--lbt-brand); color: #fff; }
.lbt-btn { border: 1px solid var(--lbt-border); background: var(--lbt-bg); color: var(--lbt-text); padding: 5px 12px; border-radius: 8px; font: inherit; cursor: pointer; }
.lbt-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.04)); }
.lbt-btn:disabled { opacity: .55; cursor: default; }
.lbt-btn-danger { background: var(--lbt-danger); border-color: var(--lbt-danger); color: #fff; }
.lbt-banner { padding: 8px 12px; line-height: 1.5; border-radius: 8px; border: 1px solid var(--lbt-border); background: var(--lbt-bg-sub); font-size: 13px; }
.lbt-warn { color: var(--lbt-warn); }
.lbt-error { color: var(--lbt-danger); }
/* 横幅容器：多条时竖排但收紧间距 */
.lbt-banners { display: flex; flex-direction: column; gap: 6px; }
/* 常驻环境条：一行说完「现在是什么账户」，不占横幅位置 */
.lbt-envline { margin: 0; font-size: 12px; color: var(--lbt-mute); display: flex; align-items: center; gap: 6px; min-height: 18px; }
.lbt-envline::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--lbt-mute); flex: 0 0 auto; }
.lbt-envline-live { color: var(--lbt-sub); }
.lbt-envline-live::before { background: var(--lbt-danger); }
.lbt-envline-warn { color: var(--lbt-warn); }
.lbt-envline-warn::before { background: var(--lbt-warn); }
` }))
