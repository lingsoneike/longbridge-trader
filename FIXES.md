# 修复记录：对照《长桥交易插件-代码审查-2026-11-28》

审查报告列 66 条（2 P0 / 29 P1 / 35 P2）。本文件逐条对照修复结果，全部 66 条已落到代码，`npm test` 六套全绿。

```
cd longbridge-trader && npm test
# contract 151 · unit 1058 · blackbox 34
# load 24 tools · smoke 16 · gates 61 · render 5 · panel 6 · modes 13 · flow 20 · broker 6 · blackbox 16+11+4+3
```

改动范围：`index.js`、`client.js`、`lib/*.js`（新增 `lib/broker-perf.js`、`lib/broker-guard.js`、`lib/broker-orders.js`、`lib/capabilities.js`、`lib/fx.js`、`lib/watchdog.js`、`lib/fill-model.js`、`lib/reconcile.js`、`lib/exposure.js`）、`locale/*.json`、`test/*.mjs`（新增 `test/modes.mjs`、`test/unit/**`、`test/blackbox/**`）、`ui/**`、`docs/**`、`scripts/**`、`README.md`。

---

## 0. 对账、券商敞口软闸、巡检退避（2026-11-29 第四轮）

用户要求（原话「全做掉」）：把实盘三处"钱和事实对不上"的地方补上——日终/启动对账、以券商持仓为准的限额软闸、巡检退避与熔断。

| 改动 | 做法 | 位置 | 验证 |
|---|---|---|---|
| 对账收敛未知单 | 快照里把 `persisted.liveOrders` 与券商委托按 `orderId`、再按 `lbt:<ticketId>` 备注双路匹配；只有 id/状态/成交数量变化才产 patch（防 15 秒轮询重写 state.json），5 分钟内算 `TOO_EARLY`、超期算 `NOT_REPORTED`、3 天丢弃为 `stale`；变化或 `unknown` 上升写 `live.reconcile` 审计 | `lib/reconcile.js`、`index.js`（`uiSnapshot` 的 reconcile 块） | `test/unit/reconcile.mjs`；`test/blackbox/http.mjs` 断言 paper 模式下 `reconcile === null` |
| 券商敞口软闸 | `brokerExposure` 按币种汇总券商持仓（成本价，无报价也用成本价）+ 在途买单剩余名义；`exposureGate` 与池预算（折成该币种）比较；`brokerExposureGate=warn` 只报告、`block` 在 `lb_propose`/`lb_review` 拒绝超预算新买入，`lb_execute_ticket` 与所有卖单不拦 | `lib/exposure.js`、`lib/config.js`、`index.js`（`brokerExposureNow`/`assertExposureRoom`） | `test/unit/exposure.mjs`；面板资金池卡片显示敞口行 |
| 巡检退避与熔断 | 失败按 2 的幂退避（60s→…→15min 封顶），成功清零；连续 5 次进 `open` 并写 `guard.watchdog.circuit` 审计；`setInterval` 改自调度 `setTimeout`，`ctx.effect` 清理函数 `clearTimeout` 并置 `stopped` | `lib/watchdog.js`、`index.js`（调度 effect） | `test/unit/watchdog.mjs` 19 条（含 `backoffDelay`/`circuitState`/`nextRunState`/`describeScheduler`） |
| 券商委托行带备注 | `brokerOrderRow` 增 `remark`；`mergeBrokerOrders` 多返回 `all`（含已终结单，对账要用） | `lib/broker-orders.js` | `test/unit/broker-orders.mjs` 17 条 |
| 面板可见 | 资金池卡片显示券商敞口（超预算用警告色）；券商委托卡片显示对账结论（`unknown>0` 用警告色）；巡检卡片显示退避/熔断状态 | `ui/views/overview/{pools,orders,guard}.js` | `test/panel.mjs` 新增「提交结果未知」「超出池预算」断言 |

会改变既有行为：`brokerExposureGate` 默认 `warn`，不会拦单；`mergeBrokerOrders` 返回值多一个 `all` 字段；
快照新增 `reconcile`、`exposure`（paper 模式为 `null`）与 `watchdog.{failures,circuit,nextAt,currentIntervalMs,scheduler}`。

## 0.1 成本模型改成「不认识就拒绝」（2026-11-29 第三轮）

用户要求：不认识的市场不要按猜出来的费率算。以错误成本跑出来的盈亏会一路污染模拟盘业绩、回测收益和置信度校准，所以宁可失败。

| 改动 | 做法 | 位置 | 验证 |
|---|---|---|---|
| 费率表不再兜底港股 | `marketKey()` 对未知市场返回 `null`（原 `return 'HK'`），`estimateFees` 抛 `[UNKNOWN_MARKET]` 并带 `code` | `lib/costs.js` | `test/unit/costs.mjs` 14 条：`marketKey('JP')===null`、空输入也抛、message 含 `HK / US / CN` |
| 模拟盘先认后缀 | `place()` 要求 `.HK/.US/.SH/.SZ`，否则 `UNKNOWN_MARKET`；`sweep()` 跳过认不出市场的遗留挂单而不是抛错毒化整轮 | `lib/paper.js` | `test/unit/paper.mjs` 75 条：`7203.T` 被拒且提示带代码 |
| 回测按市场拒绝 | 本地 `marketOf()` 对未知后缀返回 `null`（无 symbol 才用调用方默认 HK），`runBacktest` 抛 `[UNKNOWN_MARKET]` | `lib/backtest.js` | `test/unit/backtest.mjs` 22 条：`market:'JP'` 与 `symbol:'7203.T'` 都抛 |
| 文档同步 | `allowedMarkets` 行与 Paper-mode limitations 说明「成本是拒绝而不是猜」；`docs/business-model.md` 第 11 条改为已修 | `README.md`、`docs/business-model.md` | — |
| 顺手修数值解析 | `num()` 改成先看 `value` 再看 `toString`，且解析失败继续试下一个访问器（原先 `{ value: 12 }` 会先命中 `Object.prototype.toString` 得到 NaN） | `lib/format.js` | `test/unit/format.mjs` 21 条（原「文档化缺陷」两条翻成修复后契约） |

行为变化：以前能跑通的非 HK/US/CN 回测与 `estimateCommission(...,'JP')` 现在直接报错；这是有意的，历史兜底数字不可与新版比较。

## 0.2 常驻巡检、模拟盘成交约束、汇率折算（2026-11-29 第二轮）

用户要求：插件自己常驻巡检、模拟盘加成交量/排队约束、引入汇率折算，其余点自己取舍，写进设计文档并写明优缺点。设计与取舍见 `docs/business-model.md`。

| 改动 | 做法 | 位置 | 验证 |
|---|---|---|---|
| 常驻巡检 | `watchdogTick()` 在 `ctx.effect` 里每 `watchdog.intervalMs`（默认 60s，15s~30min）刷新持仓/挂单/focus 的行情，先 sweep 再 `guardScanDetailed`，本地模拟盘自动平仓、券商只报警；`planGuardActions` 是纯函数决策层 | `lib/watchdog.js`、`index.js`（`watchdogState`/`watchdogTick`/`ctx.effect` 在 `webServer?.register` 判断之外） | `test/unit/watchdog.mjs` 13 项 |
| 成交量参与率 | 单笔最多吃掉当日成交量的 `participationRate`（默认 5%），`baseline` 取下单时已成交量、跨日重置；MO 超量返回 `VOLUME_LIMIT`，可成交 LO 超量转挂单 | `lib/fill-model.js`、`lib/paper.js`（`place`/`sweep`） | `test/unit/fill-model.mjs` 15 项 + `test/unit/paper.mjs` 5 项 |
| 排队 | 默认 `fillOnTouch=false`：限价单需要价格穿越，触价不算成交；可配置回旧行为 | `lib/paper.js`（`crossesQueue`） | `test/unit/paper.mjs` |
| 汇率折算 | `poolBaseRows` 把各币种现金折成基准币种再按权重切预算；`availableInCurrency` 折回币种；缺汇率返回 `NO_FX_RATE` 并给出配置示例，`lb_propose`/`lb_review`/`lb_execute_ticket` 三处 `assertPoolAllowance` 拦下 | `lib/fx.js`、`lib/pools.js`、`index.js` | `test/unit/fx.mjs` 9 项 + `test/unit/pools.mjs` 6 项 |
| 面板 | 资金池卡改画基准币种预算（逐币种明细折叠）、缺汇率提示；巡检卡显示常驻巡检状态；限额卡显示成交约束；设置页新增「运行策略（只读）」 | `ui/views/overview/{pools,guard,limits}.js`、`ui/pages/SettingsPage.js` | `test/panel.mjs`、`test/render.mjs` |
| 可配置化 | 新增 `participationRate`/`fillOnTouch`/`fx`/`watchdog`/`perfWindowDays`/`proposalTtlMs`/`approvalTtlMs`；票据 TTL 从常量改为参数，过期文案按实际分钟数 | `lib/config.js`、`lib/tickets.js` | `test/unit/tickets.mjs` 3 项 |
| 快照 | 新增 `watchdog`、`fx`、`fillModel`、`pools.base`/`baseTotal` | `index.js`（`uiSnapshot`） | `test/blackbox/http.mjs` |

---

## 0.3 拆模块、补三层测试、修 20 处行为（2026-11-29）

用户要求：把插件分成细粒度模块，每个模块单独白盒测试，再补黑盒测试，报覆盖率，并指出不合理、解耦与扩展性问题、能否上框架。

| 改动 | 做法 | 位置 | 验证 |
|---|---|---|---|
| 能力矩阵独立成模块 | `capabilitiesFor(mode)` + `CAPABILITY_KEYS` 从 `index.js` 抽出；`lib/mode.js` 的 `limits` 改为派生，`poolView`/`poolAllowance` 不再比 `mode === 'paper'` | `lib/capabilities.js`、`lib/mode.js`、`index.js` | `test/unit/capabilities.mjs` 6 项 |
| 面板动作表 | `uiAction` 里 18 个 `if` 改成 `PANEL_ACTIONS` 表，`BAD_ACTION` 文案由表生成 | `index.js` | `test/blackbox/http.mjs` 断言文案含 `pool-allocate` |
| 白盒测试 | 34 个 `test/unit/*.mjs`（一模块一文件）+ `test/unit/_harness.mjs`，全部走 `scripts/test-unit.sh` | `test/unit/**` | 942 条检查 |
| 黑盒测试 | `test/blackbox/_env.mjs` 按宿主方式装机：临时 `USERPROFILE`、stub `dsh-tools`、`apply()` 一次，把注册的 routes 接到真实 `http.createServer` | `test/blackbox/**` | `http.mjs` 15 项 + `tools.mjs` 11 项 |
| 覆盖率工具 | `scripts/coverage.sh` 逐套件跑 `NODE_V8_COVERAGE`（本环境 node 不能 spawn 子进程），`scripts/coverage.mjs` 纯解析 | `scripts/**` | `coverage/coverage.md` |
| 模块清单 | `scripts/inventory.mjs` 统计行数/导出/fan-in/fan-out/循环依赖/未解析导入 | `scripts/inventory.mjs`、`docs/modules.md` | 34 模块，0 循环，0 未解析 |
| 修 `broker-orders` | 未成交状态表补 `WaitToReplace`/`PendingReplace`/`WaitToCancel`/`DelayedNotReported`，否则这些单显示成"已结束" | `lib/broker-orders.js` | `test/unit/broker-orders.mjs` |
| 修 `broker-perf` | 成交价 `executedPrice > 0` 才用（0 曾吞掉 `avgPrice`）；时间取"第一个可解析"而非"第一个非空" | `lib/broker-perf.js` | `test/unit/broker-perf.mjs` |
| 修 `live-journal` | `pruneLiveIntents` 坏 `updatedAt` 不再遮蔽有效 `at`（意图会永远清不掉） | `lib/live-journal.js` | `test/unit/live-journal.mjs` |
| 修 `guard` | `guardScan()` 无参不再抛错；净空头时 `share`/`amount` 不再为负或 0；非有限权重跳过 | `lib/guard.js` | `test/unit/guard.mjs` 21 项 |
| 修 `paper` | `place()` 增 `BAD_SIDE`、`BAD_PRICE`、卖出超持仓 `INSUFFICIENT_POSITION`；`applyDividend` 缺省税率走市场默认（US 30% / CN 10%） | `lib/paper.js` | `test/unit/paper.mjs` 69 项 |
| 修 `cli`/`sdk`/`feed` | 非对象 K 线行过滤；`expandHome` 非字符串原样返回、`explainError` 不再产出 `[object Object]`；空数值字段返回 null（缺失昨收不再显示 -100%） | `lib/cli.js`、`lib/sdk.js`、`lib/feed.js` | 各自 unit |
| 修 `crews`/`evidence`/`tickets` | 团队编号不复用已发号；`resolveConfidence` 缺省 cap 不再 NaN；票据过期改状态后重新签名 | `lib/crews.js`、`lib/evidence.js`、`lib/tickets.js` | 各自 unit |
| 修 `risk`/`quant` | `BAD_SYMBOL` 补 `ok:false`；`limitFor('  ')` 返回 null；显式 0 不再被 `||` 顶回默认；NaN notional 不再产出 NaN 止损 | `lib/risk.js`、`lib/quant.js` | 各自 unit |
| 修 `state`/`pipelines`/`pools` | 管线日桶按"日期+币种"翻篇；`describeChange` 认 `direction`；卖出票据不占买入额度、开空占总额度、`maxPositions` 认空头、id 载入转大写；资金池指令保留 `at` | `lib/state.js`、`lib/pipelines.js`、`lib/pools.js` | unit + `test/unit/pipelines.mjs` 72 项 |
| 修 `perf`/`backtest` | 当日已实现盈亏同步记进币种桶；按日排序改按日期而不是星期字符串；回测规则参数非法时返回 `BAD_PARAMS`（负 lookback 曾让几乎每根 bar 都买入） | `lib/perf.js`、`lib/backtest.js` | 各自 unit |

覆盖率：**71.9%**（11848/16468 行）；`lib/` 除 4 个外部接口模块（83%–86%）外全部 95%+，15 个 100%；`index.js` 40.9%。详见 `coverage/coverage.md` 与 `docs/testing.md`。

---

## 0.4 三种模式各看各的账（2026-11-29，按 A+B+C 修）

用户问「插件模式、长桥模拟、实盘展示的东西相同合理吗」。不合理：同一套卡片换文案，broker 模式下业绩/巡检/再平衡/池使用率仍从冻结的 `paper.state` 算，于是"没有数据"被画成"没有触发"。

| 改动 | 做法 | 位置 | 验证 |
|---|---|---|---|
| A · 服务端说清每个模式能显示什么 | 新增 `capabilitiesFor(mode)` → `{ledger, orders, cancel, limits, pools, guard, rebalance, performance, confirmCode, shadowBook}`，随 snapshot 返回；UI 按字段决定卡片，不再比 mode 字符串 | `index.js`（`uiSnapshot`）、`ui/views/overview/*` | panel 断言 paper 的 `capabilities` |
| A · 券商委托进面板 | `brokerOrdersFor` 读 `todayOrders`，并入「已提交但没有 orderId」的意图（避免未知提交看起来什么都没发生）；8s 缓存，失败回退旧数据并标注秒数。行映射抽到 `lib/broker-orders.js`（纯函数，无券商连接也能测） | `index.js`、`lib/broker-orders.js` | panel broker 用例渲染「券商委托」 + `test/modes.mjs` 3 项 |
| A · 券商业绩 | 新增 `lib/broker-perf.js`：`historyOrders` 的成交按 FIFO 复算已实现盈亏（多空双向、部分成交、跨币种分桶），费用单列；180s 缓存，失败标注分钟数 | `lib/broker-perf.js`、`index.js` | `test/modes.mjs` 10 项 |
| A · 券商巡检 | 新增 `lib/broker-guard.js`：券商持仓按成本价塑形后复用 `guardScanDetailed`，**主动放弃 MAX_HOLD**（券商不报开仓时间，编一个日期会把"未知"变成假警报） | `lib/broker-guard.js` | 同上 |
| A · 票据账本标记 | 只有实盘里 park 到本地账本的单才是"影子单"；长桥模拟单标"券商模拟" | `index.js`（tickets.shadow）、`ui/views/overview/tickets.js` | panel |
| A · 撤单 | `uiOrderCancel` 支持券商单：只撤本插件提交的（`liveIntentFor` / `isOurLiveOrder`），券商人工单拒绝并说明去券商 App；撤单前 `auditStrict` 记账，成功后失效缓存 | `index.js` | 未单测（需券商凭证），逻辑与 `lb_cancel_order` 同源 |
| A · 平仓 | broker-paper 平仓明确拒绝（原来会 404 NO_POSITION，读起来像"没持仓"） | `index.js`（`uiPositionClose`） | 同上 |
| C · 再平衡 | broker 模式返回 `unsupported` 文案，卡片说明「券商持仓没有资金池归属」，而不是画"权重一致" | `index.js`、`ui/views/overview/rebalance.js` | panel 断言不再出现「权重与持仓一致」 |

新增测试 `test/modes.mjs`（round trip、亏损、部分成交、先卖后买、窗口外/未成交、双币种、止损、止盈、拒绝 MAX_HOLD、无成本价跳过），已接进 `npm test`。

---

## 0.5 面板界面重构（2026-11-29）

不是修 bug，是把 `client.js` 从 2577 行的单文件改成「生成产物 + 41 个 `ui/**` 模块」，顺带重排信息架构。行为契约不变：仍然只有 4 个视图、仍然不能下单、`/api` 三条路由、CSRF、mode 持久化都原样。

| 改动 | 做法 | 位置 | 验证 |
|---|---|---|---|
| 界面拆成组件 | 每个文件 `define(name, deps, factory)`，`scripts/build-ui.mjs` 零依赖拼接；`need()` 懒求值，模块可移动/删除 | `ui/**`、`scripts/build-ui.mjs` | `npm run check:ui` + `new Function` 解析 |
| 总览不再挤成一张网格 | 新 IA：数字条 → 关注条 → 两栏（左=持仓/挂单/票据，右=资金池/管线/限额/业绩/模型）→ 底部巡检/再平衡；1100px 折单列 | `ui/views/overview/**` | panel 测试 text 覆盖 + 手工看渲染树 |
| 10 列管线表换速览 | 卡片里只放 6 条（编号/名称/方向/额度条/当日笔数/状态）+「全部管线 →」，整表留在管线管理 | `ui/views/overview/pipelines.js` | 同上 |
| 弹窗统一 | 一份 `Modal`（焦点陷阱、×、footer、busy 时禁关），4 个弹窗不再各写一遍遮罩 | `ui/components/modal.js`、`dialogs.js` | render 5 项 + 手工 |
| 横幅收敛 | 常驻环境说明降为一行 `EnvLine`，只给错误/无凭证/额度满留 banner | `ui/layout/banners.js` | render「STEP_TOO_LARGE」仍渲染 |
| 样式按区域分文件 | `ui/styles/{base,cards,forms,dashboard,responsive}.js` 按原顺序拼接，class 前缀与宿主 token 不变 | `ui/styles/**`、`ui/components/styles.js` | 视觉与旧版一致（手工） |
| 测试桩对齐 React | `createElement` 现在把 rest children 放进 `props.children`，否则组件化后 `{ children }` 全是 undefined | `test/render.mjs`、`test/panel.mjs` | panel 6 项全绿 |

新增命令：`npm run build:ui`（重建 `client.js`）、`npm run check:ui`（产物过期则非零退出）。`npm test` 现在先构建再跑 7 套测试。

---

## A. 票据流水线与实盘风控（1 P0 / 6 P1 / 5 P2）

| 条目 | 修法 | 位置 | 验证 |
|---|---|---|---|
| A-P0-1 确认码回显 | 两条错误文案删掉 `${confirmNonce}`，只提示"去面板「最近票据」读给执行者"；`validateOrder` 的报错面不再含确认码 | `lib/risk.js` 的 `validateOrder` confirm 分支 | gates「confirm errors never echo the code」 |
| A-P1-1 缺币种档位变 0 | `limitFor()` 解析不出档位返回 `null`；`maxOrderNotional`/`maxDailyOrders`/`maxDailyNotional` 为 `null` 时报 `LIMIT_NOT_CONFIGURED`，不再静默关闭上限 | `lib/risk.js:60`、`validateOrder` | gates「a missing per-currency limit is not "unlimited"」 |
| A-P1-2 卖单被池额度拒 | `poolAvailable` 只在 `side === 'Buy'` 时校验；卖出释放额度，不受池预算限制 | `lib/risk.js` `validateOrder` | gates「a sell is not blocked by the pool budget」 |
| A-P1-3 live `maxNewPositions` 数纸面 | 新增 `liveHoldingsCount()`（CLI `cliPositions` → OpenAPI `trade.stockPositions`）；live 用它 + 在途票据计数，读不到即 `POSITIONS_UNAVAILABLE` | `index.js` `lb_propose` | 代码走查 + flow |
| A-P1-4 重复单竞态 | `lb_propose` 在 `createTicket` 后立即 `rememberOrder({fingerprint, ticketId})` 占位；校验与提交之间不再有"两张票都看到空列表"的窗口 | `index.js` `rememberOrder`/`lb_propose` | gates「the fingerprint is reserved at proposal time」 |
| A-P1-5 票据不绑模式 | `createTicket(..., mode)` 存 `mode` 并纳入 canonical 签名；`lb_execute_ticket` 先跑 `ticketModeMismatch()`，模式变了报 `MODE_CHANGED` | `lib/tickets.js:49`、`:317`、`index.js` execute | gates「a ticket approved for paper cannot execute live」 |
| A-P1-6 审核后只剩 1 分钟 | `reviewTicket` 的 `expiresAt = now + APPROVAL_TTL_MS`（5 分钟），提案 TTL 只约束未审核票据 | `lib/tickets.js:138` | 代码走查 |
| A-P2 买入名义取 min | 统一 `referencePrice = last === null ? price : Math.max(price, last)`（买卖同口径，与 `pipelines.js` 的 `max` 一致） | `lib/risk.js` `validateOrder` | gates「a buy is sized at the higher of limit and last」 |
| A-P2 import 不验签 | `importTickets` 对 approved/used 票据校验 HMAC，不符丢弃并计数告警 | `lib/tickets.js:290` | gates「a restored ticket with a broken signature is dropped」 |
| A-P2 实盘撤单无归属 | `rememberLiveOrder()`/`isOurLiveOrder()`；撤非本插件订单必须 `confirm='CANCEL_ANY'`，否则 `ORDER_NOT_OURS`，覆盖写 `cancel.override` 审计 | `index.js` `lb_cancel_order` | 代码走查 |
| A-P2 `lb_review` 忽略落盘 | 检查 `persistState() === false` 即抛 `PERSIST_FAILED`（票没落盘就别声称审核通过） | `index.js` `lb_review` | 代码走查 |
| A-P2 `lb_status` 票据口径 | 拆成「票据总数」与「今日新提案」（`tradingDayKey()` 过滤） | `index.js` `lb_status` | 代码走查 |

## B. 模拟盘账务与费用（1 P0 / 7 P1 / 3 P2）

| 条目 | 修法 | 位置 | 验证 |
|---|---|---|---|
| B-P0-2 平空造钱 | 开空只记卖出所得；平空 `cash -= notional + fees.total`，不再退"从未扣过"的保证金；`realized` 扣开仓费份额 | `lib/paper.js:671` `_closeShort` | gates「opening and closing a short at the same price loses exactly the fees」 |
| B-P1-1 冻结被吃掉 | `availableCash()`=现金−空头保证金−未成交买单冻结；`place()` 即时买入按 `availableCash` 判断并解释差额 | `lib/paper.js:588`、`:338` | smoke + 代码走查 |
| B-P1-2 空头无行情 | `guardScanDetailed()` 覆盖空头（成本 `short.avgPrice`、盈亏取反），无行情/无成本记 `skipped` 并输出「未评估：…」 | `lib/guard.js:23`、`index.js` `lb_guard` | gates guard + flow |
| B-P1-3 `initialCash` 不生效 | 账本文件不存在时用传入 `initialCash` 建账 | `lib/paper.js:189` | 代码走查 |
| B-P1-4 现金不分可用 | `lb_positions` 模拟盘现金行追加「可用」`paper.availableCash` | `index.js` `lb_positions` | 代码走查 |
| B-P1-5 拆股不调挂单 | `applySplit` 重算该标的未成交挂单（股数×比例、限价÷比例并取整到 tick、名义、买入冻结） | `lib/paper.js` `applySplit` | gates「a split rescales resting orders」 |
| B-P1-6 `save()` 失败静默 | `save()` 失败抛 `PERSIST_FAILED`；`mark()` 用 `safeSave()`；成交回执在审计写失败时带 `warning` 并透出到工具输出 | `lib/paper.js:234`、`:250` | gates + flow |
| B-P1-7 派息只处理多头 | `applyDividend` 支持空头付息，按市场税率（US 30% / CN 10% / HK 0，可传 `taxRate`），记录 `taxRate`/明细 | `lib/paper.js` `applyDividend` | 代码走查 |
| B-P2-1 跨池校验漏空头 | `_poolConflict` 同时检查 `state.shorts` | `lib/paper.js:294` | 代码走查 |
| B-P2-2 成交模型理想化 | `sweep()` 接受 `slippageBps`/`maxQuoteAgeMs`（由 `settings` 注入），过期报价跳过，支持部分成交并保留剩余 `New`；`lb_status` 的滑点说明与实现一致 | `lib/paper.js:738`、`index.js` `lb_quote` | flow + 代码走查 |
| B-P2-3 `place()` 不校验股数 | 非正整数直接 `BAD_QUANTITY` | `lib/paper.js:338` | 代码走查 |

## C. 行情与券商接入（0 P0 / 5 P1 / 5 P2）

| 条目 | 修法 | 位置 | 验证 |
|---|---|---|---|
| C-P1-1 CLI 报价无时间 | `normalizeQuoteRows` 写 `quotedAt`(ISO)/`timestamp`(ms)/`quotedAtSource:'fetch'`；`STALE_QUOTE` 因此真正生效 | `lib/cli.js` `normalizeQuoteRows` | smoke + 实测 CLI 输出 |
| C-P1-2 时区错位 | 新增 `parseExchangeTime(text, marketOrTz)`（`Intl` 求交易所偏移，处理 DST）；`quoteAgeMs(quote, now, {market})`，未来 >120s 返回 `null` | `lib/market.js`、`lib/feed.js` | gates「quoteAgeMs understands exchange time」 |
| C-P1-3 每手从未校验 | CLI `lot_size` 归一后透传到 quote；live + HK 取不到每手 → `LOT_UNKNOWN`（paper 放行） | `lib/cli.js`、`lib/risk.js` | gates「HK live order without a board lot is refused」 |
| C-P1-4 明文临时文件 | 删除 `%TEMP%` 方案，DPAPI 脚本改 `spawnSync(powershell, ['-Command', ...], {input})` stdin/stdout，全程不落盘 | `lib/vault.js` | PowerShell 直测往返；Node 路径受沙箱限制见「降级」 |
| C-P1-5 保险箱异常被吞 | `openVault` 区分"文件不存在"(null) 与"解不开"(`VAULT_BROKEN`)；`resolveCredentials` 返回 `vaultBroken/vaultError/vaultStatus` 并在 `lb_status` 显示「保险箱损坏，已降级」 | `lib/vault.js`、`lib/sdk.js`、`index.js` `lb_status` | 代码走查 |
| C-P2-1 A 股成交量单位 | 腾讯 `sh/sz` 的 `volume` ×100（手→股），HK/US 不变 | `lib/feed.js` | 代码走查 |
| C-P2-2 半日市 | `sessionState(..., {earlyClose})`：内置 US 7/3、12/24、感恩节次日（13:00）、HK 12/24、12/31（12:00），返回 `earlyClose/earlyCloseAt` | `lib/market.js` | 代码走查 |
| C-P2-3 `parseCliJson` 只取首段 | 扫描所有顶层 JSON，遇 `error` 或 `code>=400` 抛 `CLI_ERROR`（带原文前 200 字） | `lib/cli.js` | 代码走查 |
| C-P2-4 停牌/missing 被丢 | quote 带 `halted`；`cliQuoteScan` 保留 `missing[{symbol,reason}]`；`lb_quote` 显示「价格（停牌）」 | `lib/cli.js`、`lib/feed.js`、`index.js` `lb_quote` | 代码走查 |
| C-P2-5 快照口径不一 | 三路快照统一带 `source` 与真实 `at`（`timestamp`/取回时刻），`lb_propose` 显示「取于 …」 | `index.js` `lb_propose` | 代码走查 |

## D. 资金池 / 管线 / 团队 / 状态 / Web 服务（0 P0 / 4 P1 / 5 P2）

| 条目 | 修法 | 位置 | 验证 |
|---|---|---|---|
| D-P1-1 团队凭证不是作用域 | `lb_pipeline create` 拒绝带 `crew`；`lb_guard apply` 必须带该线凭证且只平该管线；`lb_paper_reset` 有 enabled 团队即拒绝；`lb_corporate_action` 对团队持仓要求凭证 | `index.js` 四个工具 | 代码走查 |
| D-P1-2 `setCrewRequired` 吞失败 | 返回布尔，失败回滚内存；`uiCrewOpen`/`lb_crew open`/`lb_crew rotate` 抛 `PERSIST_FAILED` | `index.js` `setCrewRequired` | 代码走查 |
| D-P1-3 池已用口径 | `resting` 只算未成交买单，金额优先 `order.notional`，其次 `limitPrice*qty`，再次最新价；管线侧复用同一函数 | `lib/pools.js` `restingNotionalOf`、`lib/pipelines.js` | 代码走查 |
| D-P1-4 调权限频可绕过 | 新增独立 `state.weightChanges[{at}]`（保留 400 天），不再依赖 `decisions` 的 50 条截断；权重未变返回 `WEIGHTS_UNCHANGED` 且不占配额 | `lib/pools.js` | 代码走查 |
| D-P2-1 启用不复检预算 | `action=enable` 先 `poolQuotaHint(...)`，超预算 `POOL_QUOTA` | `index.js` `lb_pipeline` | 代码走查 |
| D-P2-2 update 造哑管线 | 抽 `validateShape()`，create/update 共用（currency↔markets↔symbols 一致性） | `lib/pipelines.js` | 代码走查 |
| D-P2-3 实盘 `lb_pools` 显示空账本 | 标题改为「实盘，仅作建议：无法可靠读取真实持仓，本插件不在此拦截」；`lb_propose` 额度行显示「不设限（实盘仅建议）」 | `index.js` `lb_pools`/`lb_propose` | 代码走查 |
| D-P2-4 审计 fail-open | `audit()` 保持不抛但计数并记 `lastError`；新增 `auditStrict()`（抛 `AUDIT_FAILED`）与 `auditHealth()`；`lb_status` 展示写入失败次数与最近路径 | `lib/format.js`、`index.js` `lb_status` | 代码走查 |
| D-P2-5 路由鉴权 fail-open | `connection` 缺失或无 `requestRejection` → 403 `AUTH_UNAVAILABLE` | `lib/server.js` | panel（ctx 桩 `requestRejection: () => undefined`）+ 代码走查 |

## E. 证据 / 置信度 / 学习 / 业绩 / 回测（0 P0 / 5 P1 / 4 P2）

| 条目 | 修法 | 位置 | 验证 |
|---|---|---|---|
| E-P1-1 证据可自签 | 域名规则加 path 约束；`addEvidence` 真实抓取 URL（8s / 256KB / 2xx / 正文含关键词）写 `verified`；`score = tier × freshness × (verified ? 1 : 0.5)`；零 verified 时 cap ≤ 0.60（构造性低于 0.65 门槛） | `lib/evidence.js` `verifyEvidenceUrl`、`addVerifiedEvidence`、`aggregate` | flow + 代码走查 |
| E-P1-2 `kind` 不落库 | 持久化 `kind/path/tier/base/freshness/score/verified`；`aggregate` 以已存 tier/score 为准 | `lib/evidence.js` | 代码走查 |
| E-P1-3 学习模型不校验 | `loadLearning` 读入即 `clampModel`，越界重置默认并标 `_clipped` | `lib/learning.js:452` | 代码走查 |
| E-P1-4 校准不分管线 | `confidenceFor` 的成交校准按 `perf.byPipeline[pipelineId]`，预判统计传 `pipelineId` | `index.js` `confidenceFor` | 代码走查 |
| E-P1-5 基准价自报 | `createForecast` 记 `baseSource`（`market`/`caller`）；结算价来源不明的样本标 `weak`（`learning.weakReasons` 增 `base caller`/`caller-price`） | `lib/outlook.js`、`lib/learning.js`、`index.js` `lb_forecast` | 代码走查 |
| E-P2 `weights` 死参数 | `base` 改加权均值（权重取 `model.weights`，全 0 回退均匀），删除 `Math.max(top1, mean)` | `lib/evidence.js` | smoke |
| E-P2 业绩口径三处 | 胜负按 position 归并；`commission` = 全部费用、`commissionOnly` 保留旧语义；`ownerTotal` 为 0 不再二次累加；新增 `byCurrency`/`mixedCurrency` | `lib/perf.js` | smoke + flow |
| E-P2 revert 不幂等 | apply 记录加 `revertedBy`，只回滚未回滚过的 apply，`generation` 只 +1；无则 `NOTHING_TO_REVERT` | `lib/learning.js` | 代码走查 |
| E-P2 回测偏乐观 | 信号在下一根开盘价成交；买卖均 `estimateFees`（含印花税）；rsi 独立周期；`decidedTrades` 排除 0 盈亏；`lb_backtest` 校验 `fast<slow`、`rsiBuy<rsiSell` | `lib/backtest.js`、`index.js` `lb_backtest` | flow |

## F. Web 面板（0 P0 / 1 P1 / 10 P2）

| 条目 | 修法 | 位置 | 验证 |
|---|---|---|---|
| F-P1-1 实盘市值恒 NaN | `quote.price` → `Number(quote?.lastDone)` | `index.js` 快照持仓段 | panel |
| F-P2-1 额度只算 HKD | `dailyQuota()` 读 `limits.dailyByCurrency`，横幅按币种显示已用满 | `client.js` | panel |
| F-P2-2 漂移显示 0.1% | `driftRatio()` 归一（>1 视为百分数），显示 5.0% | `client.js` | panel |
| F-P2-3 `percent()` 滥用 | 拆 `percent()`（变化量带符号）与 `pct()`（绝对水平不带符号），权重/占用/置信度/命中率改用 `pct()` | `client.js` | render/panel |
| F-P2-4 默认置信度 0.6 | 表单默认 `max(0.65, settings.minConfidence)`，`min` 同步 | `client.js` | panel |
| F-P2-5 轮换/关闭团队无确认 | 新增 `askRotateCrew`/`askCloseCrew`，要求输入 `ROTATE`/`CLOSE` | `client.js` | panel |
| F-P2-6 详情请求乱序 | `detailSeq` 递增丢弃过期响应；保存前校验 `pipelineDialog.id` 与已加载详情一致 | `client.js` | panel |
| F-P2-7 平仓弹窗 Esc 关不掉 | 纳入 `dialogOpen`，Esc 按层级关闭，打开时锁 `body.overflow` | `client.js` | panel |
| F-P2-8 无键盘导航/焦点 | `useFocusTrap`（Tab 循环、关闭还原焦点）；tablist ←/→/Home/End + roving `tabIndex` | `client.js` | panel |
| F-P2-9 业绩跨币种相加 | 读 `perf.totals.byCurrency`/`mixedCurrency`，每币种一行，混合时明示"不做合计" | `client.js` | panel |
| F-P2-10 i18n 只有壳 | `EN_PANEL` 58 key + `t(key, fallback)`（宿主注入优先）；`locale/zh.json`、`en.json` 各 58 key 对齐 | `client.js`、`locale/*.json` | render/panel |

## G. 跨模块（0 P0 / 1 P1 / 3 P2）

| 条目 | 修法 | 位置 | 验证 |
|---|---|---|---|
| G-P1-1 币种被悄悄合并 | `perf.byCurrency` 分桶 + `mixedCurrency`；面板按币种渲染；`lb_performance` 汇总行标注"各币种分开记" | `lib/perf.js`、`client.js`、`index.js` | smoke + panel |
| G-P2-1 模式切换语义不一 | 票据绑定 mode；写盘失败统一 `PERSIST_FAILED`；`paper.save()` 失败不再静默 | `lib/tickets.js`、`lib/paper.js`、`index.js` | gates/flow |
| G-P2-2 落盘返回值混用 | `persistState()` 返回值在 review/execute/allocate 等关键路径检查；`bumpPipelineDaily` 调用点补 `persistState()` | `index.js` | 代码走查 |
| G-P2-3 审计非全有或全无 | 成交/撤单/覆盖/guard 关键路径检查 `audit()` 结果并给 `warning`；`auditStrict()` 供需要硬失败的调用方 | `index.js`、`lib/format.js` | 代码走查 |

---

## 会改变既有行为的地方（升级前请读）

1. **按币种额度必须配全**：只写 `{HKD: 100000}` 时，USD 单会报 `LIMIT_NOT_CONFIGURED` 而不是静默放行。给每个要交易的币种补 key，或用 `default`。
2. **买入名义按 `max(限价, 最新价)` 计**：与券商冻结购买力一致，原先按成交价估的口径会在限价远高于现价时多占额度。
3. **卖出不再受池预算限制**：池满仓时卖单/止损可正常提交。
4. **票据绑定运行模式**：切 mode 后旧票执行报 `MODE_CHANGED`；审核通过后有效期重新计 5 分钟。
5. **团队凭证扩到四个口**：`lb_pipeline create`、`lb_guard apply`、`lb_paper_reset`、`lb_corporate_action`。
6. **实盘撤单**：非本插件下的单必须 `confirm='CANCEL_ANY'`。
7. **空头账务模型改了**：历史 paper 账本里空头产生的虚增现金不会自动回补——升级后建议 `lb_paper_reset` 重开模拟盘。
8. **`initialCash` 首次建账生效**：全新账本会按配置金额起步。
9. **拆股会重算未成交挂单**，不再出现拆股后挂单立即"可成交穿价"。
10. **证据未验证按半价、零验证时 cap ≤ 60%**：低于 65% 的下单门槛，等于构造性拒绝。离线环境可设 `verifyEvidence: false`（会明确标注"未校验"）。
11. **`lb_allocate` 权重没变**返回 `WEIGHTS_UNCHANGED`（不再写一条无变化的决策记录）。
12. **Web 路由 fail-closed**：`connection` 服务缺失时一律 403，不再默认放行。
13. **`lb_performance`/`lb_outlook` 的"佣金"列改为"费用合计"**（含印花税/征费/结算费），纯佣金另存 `commissionOnly`。
14. **回测改为下一根开盘成交**，买卖都计费，`fast>=slow` 直接报 `BAD_PARAMS`。
15. **成本模型不再兜底**：非 HK/US/CN 的标的与回测直接报 `UNKNOWN_MARKET`（`estimateFees` 抛错、模拟盘拒单、回测拒绝出数）。以前按港股费率硬算出来的历史回测数字不可与新版比较。
16. **模拟盘成交变慢**：默认每笔最多吃掉当日成交量的 5%（`participationRate`），且要穿价才成交（`fillOnTouch: false`）；想恢复"触价即成交、全量成交"需显式配 `fillOnTouch: true` 并调大参与率。
17. **常驻巡检默认开启**：后台每 60 秒撮合+巡检一次，模拟盘自动平掉触发止损/止盈的仓位（`watchdog.autoClose`，关掉即只报警）；券商模式只报警。
18. **资金池额度改按基准币种折算**：未配 `fx.rates` 时用内置汇率（HKD 1 / USD 7.8 / CNH 1.08），缺某币种汇率会报 `NO_FX_RATE` 而不是按 1:1 硬算。

## 验证与降级说明

- `npm test` 六套：load 24 / smoke 16 / gates 35 / render 5 / panel 5 / flow 19，全部通过。
- `test/gates.mjs` 新增 10 项断言（额度缺档、买入名义、卖单不受池限、每手缺失、确认码不回显、票据模式、坏签名票据丢弃、提案占位去重、空头往返费用、拆股重算挂单）。
- `test/flow.mjs` 显式 `verifyEvidence: false`（离线测试环境无法抓 URL），生产默认开启。
- **DPAPI 端到端未在本沙箱验证**：Node 的 `child_process` 被沙箱禁（`spawnSync powershell.exe EPERM`），改用 PowerShell 直跑同一脚本验证了"明文 → 372 字节密文 → 原文"；`vault.js` 的 spawn 路径需在真实 Windows 会话复核。
- **HK 农历除夕提前收盘**未规则化（无稳定历法表），可用 `sessionState(..., {earlyClose})` 按年传入。
- **i18n 只覆盖 58 个 key**（导航/页签/常用按钮/确认文案/额度/业绩表头），设置页表单标签、部分表头与动态长句仍是中文。
- 历史证据库没有 `verified` 字段的条目一律按"未验证"计分，如需恢复分数请重新登记（会重新抓取校验）。

---

## H. 2026-11-28 第二轮：按《模块审查与改进建议》全量修复

本节记录第二轮修复（3 P0 / 22 P1 / ~40 P2 + 复审计新增项）。当时测试为 **load 24 / smoke 16 / gates 42 / render 5 / panel 5 / flow 19**，全部通过。

### 安全边界
- **确认码与签名密钥都不落盘**：`tickets.js` 只持久化 `nonceHash`（HMAC-SHA256），明文确认码仅存进程内 `plainNonces`；`exportTickets` 主动剥掉 `nonce`。`state.js` 不再写 `key`/`keySealed`，重启后旧票据无法验签而被丢弃，未执行的票（proposed/approved）必须重新提案。这样即便有人能改 `state.json`，也伪造不出一张可执行的票。
- **票据全状态签名**：proposed 亦签名；`canonical` 覆盖 `fields.notional/currency`、`snapshotHash`、`createdAt`、`usedAt`。`importTickets` 对全部状态验签，并拒绝状态回退（used→proposed 等）。
- **人类专属动作**：`lb_allocate`、`lb_pipeline create/update/enable/disable/remove`、`lb_crew rotate/close/remove`、`lb_evidence drop`、`CANCEL_ANY` 在工具面一律 `[HUMAN_ONLY]`，改由面板会话完成；相关工具描述已同步，不再诱导 agent 调死路。
- **实盘卖出限额**：`reducesRisk` 改为按模式判断——实盘用券商持仓（未知即不豁免），只有“卖出数量 ≤ 持仓”才跳过每日笔数/名义与管线日限；开空不再豁免。提案阶段用规范化后的 `check.order` 判断，避免小写 `sell` 被误拒。
- **复核/执行顺序**：`lb_review` 增加 crew 作用域与未知票空值保护；价格漂移的 burn/consume 移到实盘确认之后；买入力查询失败改为 `LIVE_POWER_UNKNOWN` 硬失败。
- **撤单作用域**：`lb_cancel_order` 校验 crew token/管线和禁用团队；`CANCEL_ANY` 仅面板可用。

### 账本/风控
- 空头负债计入 `equityByCurrency`、`usageByPool`、`openPositionsIn`、`pipelineExposure` 与跨管线冲突；池预算/持仓数不再对空头失明。
- 部分平空按比例释放 `margin`；resting 买入回补自身 reservation 后再算可买数量；部分成交累计 `filledNotional/avgFillPrice/fees/realizedPnl`，`perf` 接受 `filledQuantity>0`。
- 拆股重算挂单的 `filledQuantity/avgFillPrice` 与 `lastPrice`；分红进入 `realized`、`realizedToday`、币种/管线日桶。
- 保护单 `pick` 拒绝符号错误（正止损/负止盈），`maxHoldDays:0` 表示关闭；`guard apply` 捕获 `placePaper` 异常。
- 现金/费用：港股印花税按整元向上取整；损坏账本回退到 `this.initialCash`；短仓 mark 不变不写盘。

### 配置/持久化/面板
- `maxDailyOrders` 支持按币种对象且 0 = 禁止；`stopLossPct/takeProfitPct/slippageBps/confidence/drift` 只接受真实有限数并夹取范围。
- 配置 `paper` 覆盖持久化的 `live`；`uiSetMode` 先落盘、失败回滚；面板 crew/pipeline 变更统一 snapshot→save→rollback；写盘失败不再假装成功。
- `recentOrders` 持久化（10 分钟、200 条）；状态密钥仅在密封成功时缓存，DPAPI 单次失败不再永久退化成 `plain:`；`saveState` 失败写日志。
- 审计：`readAudit` 只读尾部窗口、16MB 滚动；实盘下单/撤单/模式切换用 `auditStrict`（写不了审计就不发单）。
- 面板：15s 轮询加序号防旧快照覆盖；crew 详情/撤单防重入；Esc 不再在 `modeBusy` 时关闭实盘确认；每日额度按币种分别渲染；表单 label 绑定；P&L 带币种。

### 其他
- SSRF：证据校验拒绝 localhost/私网/保留地址/IPv4-mapped IPv6/多播，DNS 解析所有地址，手动跟随重定向逐跳复验。
- 证据快照保留 `verified`；重复 URL 允许同文不同标的；学习样本持久化 `priceSource/priceWeak/baseSource`，弱样本重启后仍弱；结算超过 30 天报 `TOO_LATE`；无基价的目标预判报 `BASE_REQUIRED`；Brier 排除弱价格样本。
- 回测：未平仓规则仓扣卖出费，买入持有收益计入剩余现金。

### 仍接受的风险
- `lib/cli.js` 仍用 `execFileSync`，长桥 CLI 最坏阻塞事件循环 25s；改用异步需要重写调用链。
- shadow 账本与 paper 共用现金，但预算/权益按“shadow 不占额度”契约排除；shadow 持仓期间权益可能低估。
- 票据不跨重启：这是“签名密钥不落盘”的代价，重启后未执行的票需要重新提案；当日限额/实盘订单记忆仍会恢复。
- `applySplit` 未重算 `filledNotional/realizedPnl`（金额不变，无 P1）。
- `pipelineExposure` 仍含 shadow（仅实盘建议性输出）。

---

## I. 2026-11-28 第三轮 Phase 0 + Phase 1：实盘路径两个 P1

第三轮复审报告：`../长桥交易插件-第三轮复审与-index拆分方案-2026-11-28.md`。本次只执行 Phase 0（基线）与 Phase 1（两个实盘 P1），未开始 `index.js` 结构拆分。

### L1 订单状态数字枚举
- 新增 `lib/live-journal.js`：`orderStatusName()` 把 `OrderStatus` 数值映射为名称；`isPendingOrderStatus()` 覆盖 `WaitToNew/New/WaitToReplace/PendingReplace/PartialFilled/WaitToCancel/PendingCancel/DelayedNotReported`。
- `index.js` `trackLiveOrder()` 不再 `String(status)` 后与字符串数组比较；只有非 pending 的数值状态才提前结束轮询。
- `liveFillSummary()` 返回状态名称（并附 `statusCode`），`order.live.result` 审计与 `lb_execute_ticket` 输出不再出现 “券商回报状态 7”。

### L2 超时订单可追踪、可撤
- `state.js` 的 `restoreLiveOrders` 允许没有 `orderId`、但有 `clientRequestId` 的意图行存活；`pruneLiveIntents` 保留 7 天、最多 200 行，丢弃 `rejected`。
- `placeLive()` 在 `submitOrder` 前先 `persistState()` 写入 `{clientRequestId, ticketId, symbol, side, quantity, currency, notional, pipeline, state:'submitting'}`；写盘失败直接 `[PERSIST_FAILED]`，不向券商提交。
- 提交备注追加 `lbt:<ticketId>` 标记（≤64 字符），用于与 `todayOrders()` 的 `remark` 对账；`OrderDetail` 本身不暴露 `clientRequestId`。
- 成功回填 `orderId`/`state:'accepted'`；超时保留 `state:'unknown'`，明确拒绝标 `rejected` 并清理。
- `lb_orders scope=today` 先 `syncLiveIntents(trade, orders)` 用备注标记回填未知意图，再列出仍未回报的本地意图；`lb_cancel_order` 通过 `liveIntentFor()` 取管线归属，回填后可正常撤单。
- `order.live.intent` / `order.live.result` 审计带 `clientRequestId`/`ticketId`，超时后不再只有“没有 id 的订单”。

### 测试
- `test/gates.mjs` 新增 4 项：状态名/pending 集合、无 `orderId` 意图跨重启存活、按 `clientRequestId` 合并回填、`rejected`/过期意图清理。
- `npm test`：**load 24 / smoke 16 / gates 46 / render 5 / panel 5 / flow 19**，exit 0。

### 仍未做
- L3（`liveHoldingsCount` 只数多头）仍为条件性 P2：先用真实账户确认 `stockPositions` 是否返回负数量/独立空头通道。
- `liveBuyingPower` 回退 `netAssets`、冻结股数、CLI 时间戳、OpenAPI-only 面板、影子仓显示、成交回写、部分成交日限等 P2 仍按报告 Phase 4/5 处理。
- 没有真实券商下单验证；本轮用假 `trade` 语义和纯函数测试覆盖。

---

## J. 2026-11-28 Phase 2：config / tooling 抽出

- 新增 `lib/config.js`：`normalizeConfig`、`realNumber`、`clampNumber`、`limitSetting`、`countSetting`、`normalizeHolidays` 从 `index.js` 整体搬出；`index.js` 只保留一行 import。
- 新增 `lib/tooling.js`：`loadDshTools`、`dshToolsCandidates`、`tool()`、`TEXT_OUTPUT`、`enumName`、`withTimeout`、`isNetworkError` 抽出；`tool()` 仍把 `[CODE]` 错误原样透传，其余走 `explainError`。
- 删除 `index.js` 中不再使用的 `node:path` / `node:url` import 和 `existsSyncSafe` 死代码。
- 结构调整后 `index.js` 从 6026 行降到 5653 行；`node --check` 通过。
- 顺带收紧实盘买入：`liveBuyingPower` 不再用 `netAssets` 兜底，只认 `buyPower`；读不到就 `[LIVE_POWER_UNKNOWN]` 失败关闭。
- Phase 3 已做的前三块：`lib/burn-journal.js`（票据烧毁日志/压缩）、`lib/usage.js`（按币种/管线日计数）、`lib/persistence.js`（saveOrThrow / snapshot / rollback）。
- `npm test`：**24 tools / 16 smoke / 46 gates / 5 render / 5 panel / 19 flow**，exit 0。
- 下一步 Phase 3 剩余：`lib/runtime.js` 把 `settings/paper/pools/evidence/forecasts/persisted/pipelines/crews` 的装载从 `apply()` 闭包移出；因为 `pools` 在 `lb_allocate` 会被整体替换，需要先把它改成 `rt.pools` 或带 setter 的 store。

---

## K. 2026-11-28 交易决策加入凯利/盈亏比交叉验证

- 新增 `lib/quant.js`（纯函数，不依赖网络/账本）：
  - `kellyFraction(p, b)`：`f* = (p*b - (1-p)) / b`，同时给出全凯利、半凯利、盈亏平衡胜率 `1/(1+b)` 和期望值 `p*b-(1-p)`（单位 R）。
  - `sizingCheck({equity,notional,confidence,rewardRisk,stopPct,...})`：把生效置信度当作胜率假设、把目标价/止损价（或护栏阈值）当作盈亏比，算出建议名义、当前单/建议单倍数、止损时最大亏损，并给出 `negative-edge / oversized / undersized / aligned / unknown-equity` 判定。
  - `riskBudgetShares({equity,riskPct,entry,stopPct,lot})`：按固定风险预算和最小交易单位算股数（供后续工具复用）。
- `lb_propose` 新增可选参数 `targetPrice` / `stopPrice`（必须成对；只用于计算，不改变执行价）。方向不一致、只给一个、或没有入场价时返回 `[BAD_TRADE_PLAN]`，不静默忽略。
- `lb_propose` 输出新增 3 行“量化交叉验证”：胜率假设/盈亏比/盈亏平衡胜率/期望 R、全/半凯利与建议上限、建议名义 vs 本单名义及倍数、止损最大亏损。模拟盘用该币种权益给金额；实盘权益未知时只给比例，不编造账户数字。
- 审计事件 `ticket.proposed` 增加 `sizing` 字段（p、rewardRisk、edge、kelly、recommendedFraction、suggestedNotional、orderNotional、verdict、source），便于回看“当时为什么说这笔偏大/偏小”。
- 明确边界：置信度不是校准过的胜率，凯利结果只用于发现数量级偏差，不是收益承诺，也不改变任何硬风控结论。
- 测试：`test/gates.mjs` 新增 3 项（凯利闭式解/负期望、oversized/undersized/aligned、风险预算股数），`test/flow.mjs` 增加提案输出包含“量化交叉验证/凯利”的断言。
- `npm test`：**24 tools / 16 smoke / 49 gates / 5 render / 5 panel / 20 flow**，exit 0。

---

## L. 2026-11-28 剩余非界面 bug 清理

- **管线额度**：`pipelineExposure`、`usageByPool` 跳过 `book='shadow'` 的持仓/空头/挂单；影子单只做置信度校准，不再占管线总额度或持仓名额，也不会让管线删除被影子仓挡住。
- **实盘持仓**：
  - `liveHoldingsCount` 把 CLI 返回的空数组/全零持仓当作“平仓”有效结果，不再穿透到 OpenAPI 或 null；按 `abs(quantity)>0` 计数，空头也算持仓。
  - `liveHeldQty` 使用 `availableQuantity`/`available`，冻结股数不再被当成可卖；`reduceRisk` 不会豁免券商实际卖不出的卖单。
  - `positionsTable` 对负数量显示“空”和绝对值，OpenAPI 的负数量不再显示成“多 -100”。
  - `lb_positions` OpenAPI 分支始终列出影子仓并标注“仅模拟账本，不是券商持仓”。
- **部分成交日限**：实盘终态部分成交时，先退回计划名义，再按 `filled*avgPrice` 记入当日/管线名义；未终态或未知结果保留保守的计划值。审计 `daily.adjusted`。
- **实盘订单记忆**：`liveOrders`/`liveJournal` 保留期 7→30 天、容量 200→500；更老的自家订单不再只能走 `CANCEL_ANY`。
- **审计轮转**：`rotateAudit` 保留 `.1`…`.5` 五份，不再每次滚动删掉唯一归档。
- **空头归属**：跨管线加空返回 `PIPELINE_CONFLICT`；平空订单归到空头所属管线，perf 的空头 episode 能正常闭合。
- **初始现金**：`paperInitialCash` 支持 `{HKD,USD,CNH}` 对象，只接受正数；默认仍为 1,000,000 HKD。
- 测试新增 4 项：跨管线加空拒绝、平空归属、shadow 不占管线额度、per-currency 初始现金。
- `npm test`：**24 tools / 16 smoke / 53 gates / 5 render / 5 panel / 20 flow**，exit 0。
- 仍保留的已知限制：CLI 同步 `execFileSync` 最长 25s 会阻塞事件循环；影子账本与 paper 共用现金但预算排除 shadow，持仓期间权益可能低估；一笔挂单先平空后开多仍只有单一 `effect`；CLI 行情没有交易所时间戳；实盘成交不会回写本地 perf（实盘盈亏应以券商为准）。

---

## M. 2026-11-29 OpenAPI token 类型识别（paper / live）

- `lib/sdk.js` 新增 `tokenAudience(creds)`：只读取 accessToken 的 JWT payload（不验签，签名由券商校验），识别 `ac: "lb_papertrading"` / `ik: "lb_papertrading_*"` 为 `paper`，`ac: "lb"` 为 `live`，其余或非 JWT 为 `unknown`。
- `lb_status` 增加“凭证类型”行：模拟盘 token 明确写“只能用于长桥 paper 账户，不能当作实盘”；实盘模式 + paper token 时额外打印警告。
- 面板切实盘 `uiSetMode`：token 为 `paper` 时返回 `409 PAPER_TOKEN`，不允许切到 live；避免插件把 paper 账户当实盘。
- `lb_execute_ticket` 实盘非 shadow 路径：执行前再次检查，paper token 直接 `[PAPER_TOKEN]` 拒绝，不进入下单/计数流程。
- 测试：`test/gates.mjs` 新增 token audience 用例（live/paper/unknown/非 JWT/null）。
- `npm test`：**24 tools / 16 smoke / 54 gates / 5 render / 5 panel / 20 flow**，exit 0。
- 说明：这不能替代券商侧鉴权；它只防止“插件把模拟盘 token 当成实盘 token”这类误操作。

---

## N. 2026-11-29 DEBUG / RELEASE 运行模式

- 配置新增 `runMode: debug | release`（也接受 `debug: true` 作为别名）。默认 `release`。
- `debug` 是硬覆盖：`normalizeConfig` 直接把 `mode` 固定为 `paper`；即使配置写 `mode: live`、`state.json` 记录过 live，或被人在面板点“实盘”，都不会进入实盘。
- **DEBUG 下关闭交易额度限制**：`validateOrder`、`checkPipeline`、`checkDirectives` 都接受 `unlimited`，跳过单笔名义、每日笔数/名义、资金池预算、管线单笔/每日/总额/持仓数、池 focus/maxNewPositions、60 秒重复单。仍保留标的代码、市场/管线白名单、币种、手数、最小价位、价格带、交易时段、票据审核和确认码等结构/安全校验。
- 面板：
  - 顶部显示 `DEBUG` 徽章和“DEBUG 模式：强制使用模拟盘；实盘切换已禁用，单笔/每日/池/管线额度限制已关闭”横幅；
  - “实盘”切换按钮被禁用；
  - 服务端 `uiSetMode` 仍会返回 `409 DEBUG_MODE`，不依赖前端禁用。
- `lb_status` 增加“运行模式”行和“DEBUG 交易额度已关闭”提示；`lb_execute_ticket` 对 debug 下的实盘票据返回 `[DEBUG_MODE]`，即使旧票据残留在内存。
- 测试：`test/gates.mjs` 新增 debug 固定 paper、别名、release 正常放行、拼写错误不误判，以及 unlimited 跳过金额/计数/管线/池指令但保留白名单与价格带的用例。
- `npm test`：**24 tools / 16 smoke / 58 gates / 5 render / 5 panel / 20 flow**，exit 0。
- 注意：切换 `runMode` 需要重启插件（配置在 `apply` 时读取）；重启后未执行票据本来就会失效。

---

## O. 2026-11-29 交易状态机：DEBUG / PAPER / LIVE

- 新增 `lib/mode.js`，只有三个状态：
  - `debug`：`runMode=debug`，强制 paper，不限额；
  - `paper`：`runMode=release` + `mode=paper`，不限额；
  - `live`：`runMode=release` + `mode=live`，所有单笔/每日/池/管线/持仓数/重复单限制生效。
- 能力集中在状态对象里：`live`、`limits`、`label`；调用点统一问 `limitsEnforced()` / `unlimited: !limitsEnforced()`，不再散落 `runMode==='debug'` 判断。因此 release + paper 也不会误限额。
- `transition(state, next)`：debug → live 返回 `DEBUG_MODE`；debug/paper/live → paper 允许；release paper → live 允许（仍需面板确认词 LIVE 与可用通道）。
- `uiSetMode` 走 `transition`；`uiSnapshot` 增加 `modeState`、`limitsEnforced`，`modeLabel` 使用状态 label；面板模拟盘横幅明确“不限额”，debug 横幅保留。
- `lb_status` 显示状态 id 和“实盘限额生效 / 模拟盘不限额”说明。
- 测试：新增状态机 gate（三种状态能力、debug→live 拒绝、paper↔live 转换），并保留 debug unlimited 的两个 gate；gates **58**。
- `npm test`：**24 tools / 16 smoke / 58 gates / 5 render / 5 panel / 20 flow**，exit 0。

---

## P. 2026-11-29 长桥模拟盘（broker-paper）与状态机扩展

- 状态机新增第四个状态 `broker-paper`：`runMode=release`、`mode=broker-paper`、`label=长桥模拟盘`、`limits=false`、`broker=true`。DEBUG 拒绝进入；从 live 切换必须先回 paper，避免把实盘凭证带进模拟通道。
- `normalizeConfig` 接受 `mode: broker-paper`；`config.mode=broker-paper` 在启动时固定为长桥模拟盘，不会被 `state.json` 里的 live 记录覆盖；DEBUG 仍强制 paper。
- 票据模式是四态：paper / broker-paper / live / shadow。`canonical` 签名包含 mode，`ticketModeMismatch` 精确比较，旧模式票据不能跨模式执行。
- `lb_execute_ticket`：
  - broker-paper 用 paper token 调 `submitOrder`，拒绝 live token；实盘继续拒绝 paper token。
  - 结构校验按 live（手数、价位、时段、价格带），但 `unlimited=true`、不要求确认码；不写本地 paper 账本，不占实盘每日/管线额度。
  - 提交前仍写 durable intent、remark marker `lbt:<ticketId>`，支持超时后按 `lb_orders` 对账。
- `lb_positions` / `lb_brief` / `uiSnapshot`：broker-paper 只读长桥模拟账户（paper token），不混用 CLI 实盘账户；`lb_orders` 读模拟账户委托并展示未回报 intent；`lb_cancel_order` 只能撤本插件提交的模拟盘单。
- 本地账本工具在 broker-paper 下明确拒绝，避免静默写到 `paper.json`：`lb_performance`、`lb_guard`、`lb_rebalance`、`lb_paper_reset` 返回 `[MODE_BROKER_PAPER]`；`lb_corporate_action` 返回 `[MODE_LIVE]`。
- 面板模式切换增加“长桥模拟”按钮；DEBUG 下只允许“插件模拟”；broker-paper 横幅说明“订单进长桥 paper 账户、不限额”。
- 测试：新增 `test/broker.mjs` 6 项（状态识别、paper token、限额关闭、本地账本工具拒绝），`gates` 增加 broker-paper 票据隔离与配置测试；`npm test`：**24 tools / 16 smoke / 60 gates / 5 render / 5 panel / 20 flow / 6 broker**，exit 0。
- 已知边界：模拟盘的成交与持仓以券商为准，插件本地不记 perf；`lb_propose` 的池冲突仍基于本地 paper 账本，broker-paper 下不做跨管线持仓归因；模拟账户的止损/再平衡需在长桥客户端设置。

---

## Q. 2026-11-29 状态机收敛为三态

- 删除 `DEBUG` 状态和 `runMode` / `debug` 配置分支。状态机只剩：
  - `paper` → 插件本地账本；
  - `broker-paper` → 长桥模拟账户；
  - `live` → 长桥实盘。
- `normalizeConfig` 不再返回 `runMode`；旧配置里的 `runMode`、`debug` 被忽略，`mode` 只接受精确的 `paper`、`broker-paper`、`live`，其余（含拼写错误）落到本地 paper。
- `lib/mode.js`：`modeState(mode)` 单参数；`transition` 允许三态互切；`limitsEnforced` 对 `live` 和 `paper` 为真，`broker-paper` 为假（R 节把 paper 恢复为限额）。
- `index.js`：移除 DEBUG 启动提示、`uiSetMode` 的 `DEBUG_MODE` 分支、`lb_status` 的“运行模式”行、execute 的 debug 票据拒绝；`uiSnapshot` 不再返回 `runMode` / `runModeLabel`。
- `client.js`：模式切换只保留三个按钮；删除 DEBUG 徽章、DEBUG 横幅和按钮禁用逻辑。
- 测试：状态机 gate 改为三态；旧配置键忽略用例；broker-paper 配置用例；`npm test` **24 tools / 16 smoke / 60 gates / 5 render / 5 panel / 20 flow / 6 broker**，exit 0。

---

## R. 2026-11-29 插件模拟盘恢复限额 + 刷新额度

- 状态机能力调整：`paper` 的 `limits` 改为 `true`，与 `live` 一样检查单笔/每日/现金池/管线/持仓数/重复单；`broker-paper` 保持 `limits:false`，继续不限额。
- `index.js` 新增 `uiResetPaperLimits` 和 `action: reset-paper-limits`：只允许在 `paper` 下调用，清空 `persisted.daily`、`persisted.pipelineDaily` 和 60 秒重复单窗口，写 `state.json` 失败会回滚；审计 `paper.limits.reset`。
- 面板在插件模拟盘下显示“刷新额度”按钮（二次确认），调用后刷新快照；`长桥模拟` 不显示，实盘调用返回 `MODE_NOT_PAPER`。
- `lb_status` 区分三种文案：插件模拟盘“限额生效，可刷新额度”、长桥模拟盘“不限额”、实盘“全部限额生效”。
- 面板 `ModeSwitch` 保持三态；插件模拟盘横幅改为“限额生效，可刷新额度”，长桥模拟横幅仍为“不限额”。
- 测试：状态机 gate 改为 paper/live 限额、broker 不限额；`npm test` **24 tools / 16 smoke / 60 gates / 5 render / 5 panel / 20 flow / 6 broker**，exit 0。

---

## S. 2026-11-29 长桥模拟账户面板数据修复 + 三态展示隔离

- `uiSnapshot` 长桥模拟账户改为**串行**读取余额与持仓（先余额、再持仓）：长桥 paper token 对同一账户的并发资产请求会返回 `client error (Connect)` 或超时；单边失败不再清空另一边。
- 余额字段转成数字：SDK 返回 `"14144300.00"` 字符串，面板 `num()` 只接受 `Number`，此前显示 `HKD —`；现在显示 `HKD 14,144,300`。
- 持仓成本兼容 `avgCost` / `costPrice`；券商持仓浮盈亏不再显示 `—`。
- 三态展示隔离：长桥模拟盘下
  - 现金卡标题/提示改为“长桥模拟账户 / 券商模拟账户，不是本地账本”；
  - 今日额度显示“不限额”，不再显示本地 paper 的 10/10；
  - 资金池不再展示本地已用/可用，只保留权重；
  - 管线持仓/今日列标注为“本地持仓/本地下单”；
  - 挂单卡不再把本地 paper 挂单冒充券商挂单，提示用 `lb_orders` 查看；
  - 业绩卡标注“仅本地账本，不代表长桥模拟账户”。
- `test/panel.mjs` 增加 broker-paper 渲染回归：必须出现“长桥模拟账户/不限额”，且不得出现“本地账本，不是真钱/模拟盘现金”。
- `npm test`：**24 tools / 16 smoke / 60 gates / 5 render / 6 panel / 20 flow / 6 broker**，exit 0。

---

## T. 2026-11-29 实盘低置信度提案转长桥模拟账户

- 票据账本新增第三种：`book=broker-paper`。`createTicket` 只接受 `paper` / `broker-paper` / `null`，并把它写进 HMAC 签名；批准后不能从模拟账本翻成实盘单。
- `lb_propose` 在 `live` 模式下遇到 `CONFIDENCE_TOO_LOW` / `CONFIDENCE_UNSUPPORTED` 时：
  - 若 `paperCredentialsFile` 指向可用的长桥 paper token，或当前凭证本身就是 paper token，则 `book='broker-paper'`，提示转长桥模拟账户；
  - 否则回退到本地 `paper`，并明确说明“无法提交到长桥模拟账户”。
- `lb_execute_ticket`：`book=broker-paper` 的影子单用 paper 凭证走长桥模拟提交；`brokerVenue` 覆盖凭证校验、`checkConfirm=false`、`unlimited=true`、不占实盘每日/管线额度、成交/未成交都写 `venue=broker-paper` 的审计与 journal。
- `lb_review`：两类影子单都不占资金池、跳过实盘额度；`broker-paper` 影子单审查看长桥模拟持仓，输出明确“不需要 confirm、提交到长桥 paper 账户”。
- 面板：票据表把两种影子单都标为“影子单”；`confirmCode` 只对真正的实盘票（`book=null`）显示，避免影子单生成无用确认码。
- 配置：`normalizeConfig` 新增 `paperCredentialsFile`；README 记录该键和低置信度路由规则。
- 测试：新增 gate「shadow ticket can bind to the Longbridge paper account」；`npm test` 全绿（24 tools / 16 smoke / 61 gates / 5 render / 5 panel / 20 flow / 6 broker）。

---

## U. 2026-11-29 0.12.0 静态审查修复轮

用户要求：把上一轮审查（`docs/architecture-review.md` 与随后代码走查）列的缺陷全部修掉，只做离线回归，不碰真实交易账户。15 项全部落到代码。

| # | 问题 | 做法 | 位置 | 验证 |
|---|---|---|---|---|
| 1 | 对账把 ISO 字符串 `at` 交给 `Number()`，变 `NaN→0→Infinity`，在匹配券商委托前就按 stale 丢弃——可能静默删掉一条实盘单 | 新增 `intentTimeOf()`：数字/数字串/ISO 都解析，解析不出返回 `null`；只有能算出年龄且超 3 天才丢弃，解析不出的按 `NOT_REPORTED` 留在 `unknown` | `lib/reconcile.js` | `test/unit/reconcile.mjs` 新增 ISO/数字/旧记录用例，27 条 |
| 2 | 券商模式下 `lastReconcile` 是 `const` 却被重新赋值，每一次含对账的快照都抛 `TypeError`，整份面板数据失败 | 改 `let`（`index.js:541`） | `index.js` | 静态；券商分支离线不可达（见下） |
| 3 | 面板新建/改/启用子管线不校验同池承诺总额，能从面板造出超预算配置 | 新增 `commitPipelineQuota()`，在 `commitPanelState` 的保存回调里校验，`POOL_QUOTA` 抛错时整次保存回滚；创建/更新/启停三条路由都接上 | `index.js`（`commitPipelineQuota`、`uiCreatePipeline`/`uiUpdatePipeline`/`uiTogglePipeline`） | `test/blackbox/http.mjs` 新用例：相等通过、超出拒绝并回滚 |
| 4 | 券商业绩 FIFO 在窗口起点空仓，窗口前的建仓被丢弃，已实现盈亏算短 | 用全历史成交配对，再按窗口过滤平仓；返回 `basis: 'available-history-fifo'`，取数回看放宽到 2×窗口 | `lib/broker-perf.js`、`index.js`（`brokerPerformanceFor`） | `test/unit/broker-perf.mjs` 17 条（种子仓 100→卖 120→回补 110，已实现 20） |
| 5 | 同一提案重复提交会拿到两张票据，各自审核+确认都能成交 | 提案时把 `recentOrders` 传给 `validateOrder`，并新增 `openDuplicateTicket()`：同指纹且未过期、状态 proposed/approved 的票直接 `DUPLICATE_PROPOSAL` 拒绝 | `index.js`（`openDuplicateTicket`、`lb_propose`） | `test/blackbox/directives.mjs` 第 4 条：第二张同向票被拒 |
| 6 | 执行中途面板切模式，仍可能用旧 venue/凭证提交实单 | `execute` 开头只读一次 `mode`/`enforceLimits`，凭证按这个模式取；所有慢检查之后再读一次模式，不一致抛 `MODE_CHANGED`，票据不烧 | `index.js`（`execute`） | `test/flow.mjs`、`test/modes.mjs` 全绿；黑盒覆盖凭证路径 |
| 7 | 港股手数在提案快照里被手工重建时丢掉，实盘/券商模拟审核一律 `LOT_UNKNOWN` | 三条快照构造（CLI / OpenAPI / 公开行情回退）都带 `lotSize`；`boardLot` 先读快照 | `index.js`、`lib/market.js` | `test/gates.mjs` 61 条含手数；`test/flow.mjs` |
| 8 | `maxNewPositions` 达上限时，已有仓位的减仓也一起被禁 | `checkDirectives(..., { closing })`：`closing` 跳过 focus 与仓位上限；提案侧先算 `riskReducing` 再传 | `lib/pools.js`、`index.js` | `test/unit/pools.mjs` 52 条；`test/blackbox/directives.mjs` 卖单在 cap 0 下通过 |
| 9 | 券商敞口闸只看已有敞口，不看本笔买入，仍能把自己买超 | `exposureGate({ prospective })` 增 `pending`/`projected`，按 `projected > budget` 判；提案与审核都传本笔名义（限价或快照价） | `lib/exposure.js`、`index.js`（`brokerExposureNow`/`assertExposureRoom`） | `test/unit/exposure.mjs` 25 条（含「本笔把自己顶超」） |
| 10 | 巡检在券商模式下读本地模拟持仓，用模拟仓给人报止损 | 新增 `brokerGuardPositions()`：券商模拟读长桥模拟账户，实盘读 CLI、失败回退 OpenAPI；读不到就整轮报 `BROKER_POSITIONS_UNREADABLE`，绝不拿模拟账本顶替 | `index.js`（`brokerGuardPositions`/`watchdogSymbols`/`watchdogTick`） | `test/unit/watchdog.mjs` 19 条；黑盒全绿 |
| 11 | 行情源全空时 `optionalQuotes` 返回 `{}`，巡检当成健康并清空 `lastError`，退避永远不触发 | 需要行情却拿到空集合时抛 `QUOTE_UNAVAILABLE` | `index.js`（`watchdogTick`） | 同上 |
| 12 | 模拟盘把显式 `volume: 0` 当未知成交量，市价单整笔放行 | 只把「没有这个字段」当未知；`0` 是已知答案（room 0），可成交限价单转挂单、市价单 `VOLUME_LIMIT` | `lib/paper.js`（`place`） | `test/unit/paper.mjs` 77 条 |
| 13 | 参与率额度按 UTC 日重置了基准量却没重置当日已成交，昨天的量吃掉今天的额度 | `baseInfo.reset` 时归零 `order.volumeFilled`，`_recordFill` 维护该字段 | `lib/paper.js`（`sweep`/`_recordFill`） | `test/unit/paper.mjs`（两天 sweep：200 → 600 而不是 200） |
| 14 | 模拟盘与券商共用一个日额度/管线额度，刷新模拟额度会把券商当天用量清掉；重启还可能把 broker-paper 升级成 live | 日额度与管线额度拆成 broker / paper 两套存储与读写；`restoreCounters`/`saveState` 恢复三种模式 | `lib/state.js`、`lib/usage.js`、`index.js`、`ui/views/overview/limits.js` | `test/unit/state.mjs`、`test/unit/usage.mjs` 13 条、`test/blackbox/venue.mjs` 3 条 |
| 15 | 文档与实现不一致：`lb_quote` 副作用、对账 5 分钟/3 天、敞口「本笔」、测试条数 | 文档按实现改写；`README` 的 `lb_quote` 行与 `docs/business-model.md` §8.1/§8.2/§2 同步；`docs/testing.md` 数字更新（1058/34/覆盖率 73.2%） | `README.md`、`docs/business-model.md`、`docs/testing.md` | 文档走查 |

**验证（全部离线）**：`bash scripts/test-unit.sh` 39 文件 1058 条；契约层 151 条（`load` 24 / `smoke` 16 / `gates` 61 / `render` 5 / `panel` 6 / `modes` 13 / `flow` 20 / `broker` 6）；黑盒 34 条（`http` 16 / `tools` 11 / `directives` 4 / `venue` 3）；`node scripts/build-ui.mjs` 重建 `client.js`（41 个 ui 文件）；`node --check index.js`。覆盖率全量 73.2%（13285/18156），`lib/exposure.js`、`lib/broker-perf.js`、`lib/usage.js` 等 18 个模块 100%。

**覆盖不到的一处**：券商模式的快照对账分支需要长桥模拟盘 token 才能启动（离线 boot 会 `PAPER_TOKEN_REQUIRED`），所以第 2 条与 `brokerGuardPositions` 的券商分支只有静态检查，没有自动化回归；本轮没有连接任何真实账户或券商端点。
