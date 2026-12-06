// styles — 把分块的样式表拼成一份，注入一次。
// 每个 styles/*.js 只导出字符串，不做别的事：改配色改 base，改卡片改 cards。
define('components/styles', ['styles/base', 'styles/cards', 'styles/forms', 'styles/dashboard', 'styles/responsive', 'styles/knowledge'], (base, cards, forms, dashboard, responsive, knowledge) => {
  const CSS = [base.css, cards.css, forms.css, dashboard.css, responsive.css, knowledge.css].join('\n')

  function Style() {
    return h('style', { 'data-plugin': 'longbridge-trader', dangerouslySetInnerHTML: { __html: CSS } })
  }

  return { CSS, Style }
})
