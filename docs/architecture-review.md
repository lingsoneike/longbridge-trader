# 架构评审：模块化、解耦与可扩展性

> **历史文档（2026-11-28，v0.12.0）**：以下行数与结论是评审当时的快照，不回改。当前规模见 `docs/modules.md`（`index.js` 5,826 行）；2026-11-29 的最小颗粒度拆分已抽出 76 个 `lib/` 模块并清掉工具侧 HUMAN_ONLY 之后的重复实现（`index.js` 从 7,560 降至 5,009），自有代码覆盖率 93.2%，进度与后续任务见 `docs/roadmap.md` 的「与《第三轮复审与 index 拆分方案》的关系」与 **M8**。

评审对象：`longbridge-trader` v0.12.0（35 个模块，16260 行；`lib/` 9780 行，`index.js` 6480 行）。
数据来源：`node scripts/inventory.mjs`（依赖图）、`bash scripts/coverage.sh`（行覆盖）、`test/unit/*`（白盒）、`test/blackbox/*`（黑盒）。

## 1. 现在的拓扑

```
            ┌──────────────── Host ────────────────┐
            │  工具调用（24 个 lb_*）   webServer   │
            └───────┬──────────────────────┬───────┘
                    │                      │
        ┌───────────▼──────────────────────▼───────────┐
        │ index.js  apply(ctx, config)                 │
        │  100 个闭包共享 settings/paper/persisted/…   │
        │  工具定义 | uiSnapshot | uiAction | 路由注册 │
        └───────┬──────────────────────────────────────┘
                │ 33 个 lib 模块（0 循环依赖，0 未解析导入）
   ┌────────────┼─────────────┬──────────────┬─────────────┐
   │ 领域        │ 行情/券商    │ 账本/持久化   │ 边界         │
   │ pipelines  │ market      │ paper        │ server      │
   │ pools      │ sdk         │ state        │ tooling     │
   │ tickets    │ feed        │ persistence  │ cli         │
   │ evidence   │ broker-*    │ vault        │ config      │
   │ risk/quant │             │              │             │
   └────────────┴─────────────┴──────────────┴─────────────┘
```

`lib/` 一层是健康的：无循环依赖、无幽灵导入、边界模块（`server`/`tooling`/`sdk`/`cli`/`vault`）职责单一，领域模块（`pipelines`/`tickets`/`evidence`/`risk`）自成体系。问题集中在**组合根 `index.js`**。

## 2. 结构性问题（按影响排序）

### 2.1 组合根是 100 个闭包共享的可变状态

`apply()` 内部定义了 **100 个函数**，它们通过闭包读写同一份 `settings / paper / persisted / crews / pipelines / pools / learning`。后果：

- **不可单测**：每个函数都要先跑 `apply()`，测试只能黑盒。
- **顺序敏感，且已在真实事故中付出代价**：`rebalanceBlock`/`performanceBlock` 曾因为插入位置早于 `const book = …`（TDZ）直接 500，见 FIXES.md。这类 bug 编译器不拦、单测也抓不到，只能靠端到端跑一遍。
- **副作用不可见**：`uiSnapshot` 会触发券商网络请求、写缓存、可能落盘（`persisted.liveOrders`），但名字读起来像纯读。

### 2.2 `uiSnapshot` 是 425 行的"上帝函数"

`index.js:1627` 起的 `uiSnapshot` 一个函数里同时做：

1. 决定 mode → 走本地账本还是券商（三个分支各写一遍）；
2. 拉券商委托/历史成交（`brokerOrdersFor`/`brokerPerformanceFor`，带 TTL 缓存与降级）；
3. 组装 12 张卡片的视图模型（pools/pipelines/limits/resting/orders/tickets/performance/learning/guard/rebalance）；
4. 决定失败时是报错还是**保留旧数据并标注时间**。

这四件事的变更频率完全不同（卡片布局一周改三次，账户归因很少动），却共用一段控制流。任何一处新增字段都要在 425 行里找位置。

### 2.3 同一事实有两份真相

- `lib/mode.js` 的 `modeState(mode).limits` 与 `lib/capabilities.js` 的 `capabilitiesFor(mode).limits` 原本是两个独立判断，语义都是"闸门是否生效"，值一旦分叉就会让面板说一套、执行做另一套。**本次已让 `modeState()` 从 `capabilitiesFor()` 派生**，只剩一个真相。
- `poolView()`/`poolAllowance()` 里的 `mode === 'paper'` 判断也已改为从 `capabilitiesFor(mode).pools` 派生。

现在 `limits`、`pools` 两个字段只在 `lib/capabilities.js` 定义一次。

### 2.4 错误契约不统一

黑盒测试 `test/blackbox/tools.mjs` 暴露了三种拒绝风格：

| 风格 | 例子 | 问题 |
| --- | --- | --- |
| `[CODE] 文案` | `[ORDER_NOT_OURS] …` | 调用方（模型）能按码分支，最好 |
| `HUMAN_ONLY：文案（HUMAN_ONLY）。` | `lb_crew rotate` | 码重复两遍，且不匹配 `[CODE]` 前缀 |
| 纯文案 | `lb_vault_seal` 的 confirm 校验、`lb_paper_reset` | 没有码，模型只能靠猜 |

另外 `lib/tooling.js` 的 `tool()` 只放行 `^\[CODE\]` 的消息，其余一律过 `explainError()`；`explainError` 会按网络关键词改写文案，可能把 `[SOMETHING]` 之外的真实原因吞掉。建议：统一成"所有拒绝都带码"，并让 `explainError` 只做**追加**建议、不改写原句。

### 2.5 视图整形与业务规则混层

- 业务规则（每日额度、单笔上限、池预算）散在 `index.js` 的 `poolAllowance`/`pendingCommitments`，而同类规则 `limitFor`/`sizingCheck`/`validateOrder` 在 `lib/risk.js`、`lib/quant.js`。同类规则两个家。
- 面板专用的展示决策（"读不到数据时不要画成 0"）已经正确下沉到 `ui/views/*`，但 `index.js` 仍会把 `note`/`unsupported` 这类**文案**塞进 snapshot；文案属于 UI 层。

### 2.6 `uiAction` 的 18 个 `if` 是手写路由表

`index.js:2812` 起顺序 if，新增动作要同时改：if 链、`BAD_ACTION` 的文案、面板的 `api()`。改成 `const ACTIONS = { 'pool-allocate': uiPoolAllocate, … }` 一张表，`BAD_ACTION` 文案自动从 `Object.keys` 生成。

## 3. 已经做对的部分

- **`lib/` 零循环依赖**，`server.js` 193 行只做 HTTP 边界（鉴权 fail-closed、跨域、Content-Type、64KB 上限、405、错误信封），业务全在 `api` 回调里。
- **券商数据与本地账本彻底分离**：`capabilities` 由服务端算、`broker-orders`/`broker-perf`/`broker-guard` 是纯函数（吃 orders/positions，吐行），可以脱离网络测试。
- **`client.js` 已拆成 `ui/**` 41 个源文件**，`define/need` 惰性注册，构建产物仍是单文件，测试用 `new Function` 直接跑。
- **降级策略明确**：读不到券商数据时保留旧值 + 标注"N 秒前"，而不是把"未知"画成"没有"。

## 4. 拆分路线（按收益/风险排序）

| 步骤 | 内容 | 预估 | 风险 |
| --- | --- | --- | --- |
| ✅ 已做 | `lib/capabilities.js`（纯函数 + 6 条单测） | 60 行 | 低 |
| 1 | `lib/broker-context.js`：`mode → {kind, trade, account, note}`，把 `liveChannels`/`credentials`/`contexts`/`brokerPaperAccount` 四处入口合成一个 | ~150 行 | 低：只搬不改 |
| 2 | `lib/panel-snapshot.js`：`buildSnapshot(deps)`，把 425 行拆成 8 个 builder（每个 30–60 行），`index.js` 只注入依赖 | ~450 行 | 中：需同步改 panel 测试 |
| 3 | `lib/order-actions.js`：`uiOrderCancel`/`uiPositionClose` + `placeLive` 的撤单/平仓分支 | ~250 行 | 中：涉及实盘审计 |
| 4 | `lib/tools/*.js`：24 个工具定义按域拆成 8 个文件（交易/账户/管线/团队/证据/学习/运维/回测） | ~2500 行 | 低：纯搬迁，签名不变 |
| 5 | `index.js` 退化为组合根（`apply` + 依赖注入 + 路由挂载），目标 < 600 行 | — | 高：需逐步迁移 |

第 1、4 步是纯搬迁，可以先做；第 2 步会动面板契约，建议与面板测试改造同批。

## 5. 能不能换框架？

**不建议换 Web 框架**：HTTP 只有一个 193 行的边界，路由还是宿主注入的 `webServer.register({kind:'exact'})`，Express/Fastify/Nest 都会把这条边界变重，且插件包里塞不进这些依赖。

**建议用宿主已有的 Cordis 能力**（零新依赖）：

- `ctx.service('longbridge.paper', PaperLedger)` 之类把 7 份共享状态注册成服务，闭包改成 `ctx.get()`，顺序依赖由容器保证，`ctx.effect` 负责释放；
- `ctx.inject({ required: ['tools','webServer'], optional: ['betterSidebar'] })` 声明依赖，取代现在的手工 `ctx.get` + try/catch（现在服务缺失只能靠"不抛错"来降级，很难发现）；
- 配置用 Zod（1 个运行时依赖）或自带的表驱动校验替换手写 `normalizeConfig`，报错能指出字段名与期望类型。

**不建议引入 Effect/monad 风格**：交易语义的价值在"可审计、可回放"，加一层抽象会把审计点藏起来；现在 `auditStrict(..., {event, phase})` 的显式调用反而是优点。

## 6. 覆盖率

见 `coverage/coverage.md`（`bash scripts/coverage.sh` 生成）。分层看：

实测（2026-11-29 第四轮，49 个 raw dump）：**总体 72.6%**（12,963 / 17,845 行）。

- `lib/` 39 个模块里 35 个在 99%–100%（其中 27 个 100%，含新增的 `reconcile`/`exposure`）；只有四个外部接口模块低一些：`vault` 83.0%、`sdk` 83.2%、`evidence` 84.6%、`tooling` 86.0%，缺口都是"文件系统/进程/网络失败分支"，靠单元测试硬造不划算；
- `index.js`（组合根）**40.7%**（2,717/6,670 行），靠黑盒：`test/blackbox/http.mjs` 打 3 条路由的 15 种响应、`test/blackbox/tools.mjs` 打 24 个工具的契约，再加 `test/panel.mjs`/`flow.mjs`/`broker.mjs` 端到端；再往上必须把 `uiSnapshot` 拆开（见 §4 第 2 步），否则测的是同一个 425 行函数的不同分支；
- 覆盖率的**假高**风险在 `client.js`：它是生成物，不计入（`ui/**` 由 `test/render.mjs`/`test/panel.mjs` 用 stub React 跑）。

## 7. 结论

`lib/` 已经是"细粒度 + 可测 + 无循环依赖"的模块层；真正不合理的只有一个文件：`index.js` 这个 6480 行的组合根。它把**调度**（mode→通道）、**编排**（一次快照要拉哪些数据）、**视图模型**（每张卡片的字段）和**HTTP/tool 适配**四层混在一处。按 §4 的第 1、2、4 步拆完，`index.js` 会回到"组合根"的本分，配合 §5 的 Cordis 服务化，后期扩展（新增一种账户、新增一张卡片、新增一个工具）都只需改一个文件。
