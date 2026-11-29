# 面板 UI 源码

`client.js` 是**生成产物**，请改 `ui/` 下的文件，然后 `npm run build:ui`（`npm test` 会自动先构建）。

## 为什么要构建成单文件

DSH 的 client 模块加载器只给 factory 注入 React（`require` 白名单只有 `react`），而本包没有打包器，所以多个源文件必须拼回一个可被 `new Function` 执行的脚本。

`scripts/build-ui.mjs` 做的是**拼接 + 惰性注册**，不做 AST 处理：

```js
define('components/table', ['core/locale'], (locale) => {
  function Table(props) { ... }
  return { Table }
})
```

- `define(name, deps, factory)`：登记模块，此刻不执行。
- `need(name)`：按 deps 递归求值并缓存，所以文件顺序只影响可读性。
- 作用域里已经直接可用 `React` 和 `h`（factory 里创建好的），不必再传。

## 信息架构（为什么这么排）

```
┌ 顶栏：标题 + 环境徽章           模式切换 / 刷新额度 / 自动刷新 / 刷新 ┐
├ 常驻环境条（一行）：现在是什么账户、限额是否生效                       │
├ 横幅（仅异常时）：错误 / 无凭证 / 额度用满                            │
├ 视图标签：交易总览 · 管线管理 · 团队管理 · 设置                       │
├ 数字条：现金 / 持仓市值 / 浮动盈亏 / 今日额度（带 meter）             │
├ 关注条：待处理票据 / 未成交挂单 / 巡检触发 / 剩余笔数 / 启用管线      │
├ 两栏：左「正在发生」持仓·挂单·票据 │ 右「额度与管线」资金池·管线·闸门·业绩·模型
├ 一行两卡：巡检（只报告） ｜ 再平衡（只建议）                          │
└ 页脚：更新时间 + 「本页只读」                                        ┘
```

三条原则：

1. **先看到要动手的事，再看到背景数据**。票据、巡检、额度这些“等我处理”的计数放在首屏一行，不用滚到底部找。
2. **一屏之内不出现嵌套滚动**。管线表的 10 列塞进 1/3 宽的卡片必然横向滚动，所以卡片里只留 6 行速览，整表放进「管线管理」。
3. **常驻信息不占横幅**。插件模拟盘的说明是每天都一样的背景，降级成一行环境条；横幅只留给“今天不一样，需要你看一眼”的错误和额度告警。

## 组件约定

- 只从 `core/`、`components/` 取依赖，`views/` 之间不要互相 import —— 卡片要能单独删掉而页面不炸。
- 所有 class 以 `lbt-` 开头；颜色只用 `--lbt-*`（定义在 `styles/base.js`，每个都带 `--dsw-alias-*` 宿主 token 和兜底色），不要在组件里写死颜色。
- 涨跌沿用现有语义：`.lbt-up` 红（涨）、`.lbt-down` 绿（跌）。
- 不要在组件里用 `useMemo` / `useId`：测试桩只实现了 `Fragment/createElement/useState/useEffect/useRef/useCallback`。
- 不要在 `TradePage` 里增删 `useState`（顺序被 `test/panel.mjs` 按下标注入），新状态加到末尾。
- 弹窗一律用 `components/modal.js` 的 `Modal`，不要自己写遮罩。
- **不要用 `mode === 'live'` 之类的判断决定显示什么**。快照里带 `data.capabilities`
  （`ledger/orders/cancel/limits/pools/guard/rebalance/performance/confirmCode/shadowBook`），
  由服务端按模式算好；卡片读这些字段，新增一个 venue 时只在 `capabilitiesFor()` 里声明一次。
  同理，业绩看 `data.performance.source`（`local` / `broker`），委托看 `data.orders.source`，
  票据的账本看 `ticket.shadow`，不要自己拼字符串。

## 新增一张卡片

1. 在 `views/overview/` 新建文件，`define('views/overview/<name>', [依赖], (…) => { function XCard({ p }) { … } return { XCard } })`；
2. 在 `views/overview/index.js` 里把它 `need` 进来、放进返回值，并在 `OverviewView` 的两栏里排好位置；
3. 需要新数据时，只在 `pages/TradePage.js` 的 `overviewProps` 里加一行（`p.xxx` 的解构和它必须对得上，否则卡片会读到 undefined）；
4. `npm run build:ui && npm test`，再刷新页面看效果。

## 目录

| 路径 | 作用 |
| --- | --- |
| `core/` | 常量、文案与 i18n、格式化、hooks、HTTP 封装。无 UI。 |
| `components/` | 跨页面复用的基础件：`Card`/`Stat`/`Badge`/`Table`/`Modal` 等。 |
| `layout/` | 页面外壳：顶栏、状态横幅、视图标签、页脚。 |
| `views/` | “交易总览”里的每个卡片一个文件；`OverviewView` 只负责排版。 |
| `pages/` | 四个视图（总览 / 管线 / 团队 / 设置）。 |
| `styles/` | 样式按区域分片，`styles.js` 用换行拼成一段 CSS。 |
| `entry.js` | 返回插件对象：`inject`、`apply(ctx)`、`__testing`、`__internals`。 |

## 改一个卡片

1. 在 `views/overview/` 里找到对应文件（如 `PositionsCard.js`），只改它；
2. `npm run build:ui && npm test`；
3. 在真实 GUI 里刷新页面，确认“交易”入口和四个视图都在。

`__testing` 暴露了 `TradePage`、各页面与格式化函数，`test/render.mjs`、`test/panel.mjs` 依赖它们。
