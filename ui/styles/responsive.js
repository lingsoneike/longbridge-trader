// styles/responsive — 断点
define('styles/responsive', [], () => ({ css: `
@media (max-width: 720px) {
  .lbt-page { padding: 12px 12px 32px; }
  .lbt-summary { grid-template-columns: 1fr 1fr; }
  .lbt-stat-line > span:first-child { min-width: 76px; }
}
@media (max-width: 1100px) {
  .lbt-columns, .lbt-columns-even { grid-template-columns: minmax(0, 1fr); }
}
` }))
