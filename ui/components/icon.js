// icon — 侧边栏图标。宿主按 size 缩放，所以 viewBox 固定、宽高可覆盖。
define('components/icon', [], () => {
  function PanelIcon(props) {
    return h('svg', {
      width: 18,
      height: 18,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.6,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
      ...props,
    },
    h('path', { d: 'M3 17l5-6 4 3 5-7 4 4' }),
    h('path', { d: 'M3 21h18' }))
  }

  return { PanelIcon }
})
