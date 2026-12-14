# 长桥交易插件任务清单（参考同类项目）

> 本页保留旧版技术任务。当前产品方向见[投资助手设计目标](investment-goals.md)，完成情况以[逐步验收记录](investment-acceptance.md)为准。

> 版本基线：0.13.0（2026-11-29 全量实施后）
> 目的：把「参考别人怎么做」落成可执行、可验收、可估时的任务，而不是一份愿望清单。
> 原则：**只借模式，不借复杂度**。你现在的差异点是「24 个聚合工具 + 面板工作流 + 本地风控账本」，任何让这三件事变模糊的改造都不做。

## 0. 参考项目与借鉴点

| 项目 | 类型 | 借鉴什么 | 对应任务 |
| --- | --- | --- | --- |
| [longbridge/longbridge-mcp](https://github.com/longbridge/longbridge-mcp) | 同券商官方 MCP | 工具分组、`x-papertrading` 只能收紧、`_jq` 响应裁剪、输出 schema 资源、日志脱敏、调用指标 | T0.1、T1.4、T2.x、T3.x |
| [longbridge/skills](https://github.com/longbridge/skills) | 同券商官方 skills | 能力靠 skill/文档扩展而不是无限加工具；slug 不可变 | T7.2、T7.3 |
| [alpacahq/alpaca-mcp-server](https://github.com/alpacahq/alpaca-mcp-server) | 其他券商官方 MCP | toolset 白名单、paper 默认、生成+手写 override、风险分级、spec↔registry↔docs 完整性测试、paper 集成测试清理 | T0.1–T0.4、T1.1–T1.5、T7.1 |
| [nautechsystems/nautilus_trader](https://github.com/nautechsystems/nautilus_trader) | 交易引擎 | adapter 隔离、显式的「回测/实盘差异」文档、对账、状态持久化、可复现回放 | T4.x、T6.x |
| [freqtrade protections](https://www.freqtrade.io/en/stable/plugins/) | 风控框架 | `StoplossGuard` / `MaxDrawdown` / `LowProfitPairs` / `CooldownPeriod` 的参数模型与可回测性 | T5.x |
| [longportapp/openapi](https://github.com/longportapp/openapi) | 官方 SDK | 上下文划分、环境变量与日志路径约定 | T3.4、T7.2 |

尺寸：`S` ≤ 2 小时，`M` ≤ 1 天，`L` 1–2 天。优先级：`P0` 本周，`P1` 下一迭代，`P2` 有空再做。

### 实施状态（2026-11-29，0.13.0）

已完成并带离线测试（`bash scripts/test-unit.sh` 126 文件、`bash scripts/test-blackbox.sh` 14 文件、`npm run check`；契约 164、白盒 1,487、黑盒 85、自有代码覆盖率 92.8%，见 `docs/testing.md`）：

- **M0**：T0.1–T0.5 全部。catalog 是注册过滤、文档、schema 快照的单一事实源；`gen-tool-docs --check`、`check-schema.mjs` 守护漂移。
- **M1**：T1.1–T1.5、T1.7。工具暴露 `full|read-only|custom`、`paperOnly` 只收紧、权限矩阵快照（`toolMatrix()` + `dump-matrix.mjs`）、`docs/security.md`。
- **M2**：T2.1–T2.5、T2.7。`pickFields`、`fields`（positions/orders/quote）、`lb_brief detail`、默认 20 条 + `MAX_TOOL_BYTES=24_000` 截断、`docs/token.md`。
- **M3**：T3.1–T3.6。`lib/audit.js` 调用账本 + tooling 埋点 + `lb_status` 摘要 + 面板徽标，`lib/redact.js` 脱敏。
- **M4**：T4.1–T4.6、T4.9–T4.11。7 态票据状态机与 `state token`、`clientRequestId` 幂等、write-ahead + `UNKNOWN`、启动对账闸、HMAC 审批摘要、孤儿单报告、撤单 `{canceled,filled,remaining}` 与额度回滚、现金对账；T4.7/T4.8 补了对账闸阈值边界与截断 state.json 恢复用例，未穷举任务里列的 5 种对账场景。
- **M5**：T5.1–T5.4、T5.6–T5.9。三态熔断（stoploss/drawdown/cooldown）、每次提案结构化 `preTradeCheck`、提案闸与报价新鲜度、状态持久化、审计、黑盒、`docs/protections.md`。
- **M6**：T6.1–T6.6。`docs/parity.md`、`test/parity.mjs`、撮合 fuzz、`scripts/replay.mjs` + fixture、费用单一来源、testing 文档。
- **M7**：T7.1–T7.5。CHANGELOG、`docs/security.md`、README 文档导航、`check`/`coverage:gate`、release 模板。

实现偏差（有意，需按此理解验收）：

1. **T0.1**：`TOOL_CATALOG` 只存 `name/group/risk/mutating/summary`，没有 `args`；24 个 handler 仍在 `index.js` 内联，catalog 负责注册过滤、文档、schema 快照，不驱动 handler。
2. **T0.3**：快照脚本叫 `scripts/dump-tools.mjs`（`npm run update:schema`）。
3. **T1.1**：实际分组是 `market / trade / config / intel / admin`；非法值回落 **`read-only`** 而不是 `full`。
4. **T1.2**：被禁用工具**完全不注册**，直接调用得到宿主的 unknown tool，而不是 `[TOOL_NOT_EXPOSED]`；`lb_status` 显示已注册/隐藏数量。
5. **T1.3**：只读集合故意**排除** `lb_quote`（会撮合本地挂单）与 `lb_backtest`（写文件）。
6. **T1.6**：设置页只读展示当前暴露/保护状态，不提供运行期切换——注册是启动期完成的，改配置需重启；`docs/security.md` 已写明。
7. **T2.6**：当前 dsh-tools 的 `defineTool` 不接受 MCP annotations；catalog 的 `risk/mutating` 只用于文档、快照、暴露过滤与面板徽标。
8. **T5.5**：面板显示保护锁与调用错误徽标，不提供 protections 参数编辑器（配置在 `watchdog.protections`）。

### 与《第三轮复审与 index 拆分方案》的关系（2026-11-29 核实）

`长桥交易插件-第三轮复审与-index拆分方案-2026-11-28.md` 是**结构拆分线**，本清单是**能力线**；两者不是替代关系，M0–M7 不承担「`index.js` ≤ 4,000 行」的目标。

- 计划书 Phase 0/1（两个实盘 P1）与 Phase 2（config / tooling）已于 11-28 完成；Phase 3 只拆出 `lib/burn-journal.js`、`lib/usage.js`、`lib/persistence.js`，**`lib/runtime.js` 不存在**（受 `pools` 整体替换影响，需先把 store 改成带 setter）；Phase 4–7 未开始。
- 本清单实施后 `index.js` 为 **6,719 行**（`docs/modules.md` 的 inventory 口径；`wc -l` 为 6,718），高于计划书基线 5,873 行；2026-11-29 清理工具侧 HUMAN_ONLY 之后的重复实现后又减约 320 行。新增逻辑尽量进了 `lib/*`，但 24 个 handler 仍在 `index.js` 内联（见偏差 1）。
- 2026-11-29 的最小颗粒度拆分已把 24 个纯函数/展示/计算助手迁到 `lib/`（`rows`、`order-shape`、`trade-plan`、`risk-reduction`、`session`、`pending-commitments`、`pipeline-view`、`pool-view`、`pipeline-timeline` 等），并补了对应白盒与 `blackbox/fields.mjs`；组合根仍余 90 余个闭包，结构线进度记在 M8。
- 计划书要求「每个 Phase 一个 commit、可独立回滚」，当前目录不是 git 仓库，无法满足；结构线开工前先 `git init` 并提交基线。
- 剩余结构工作单列为 **M8**（见文末），不并入 M0–M7 的验收。

---

## M0 工具目录单一事实源

> 现状：24 个工具在 `index.js` 里逐个内联定义，README 的工具表靠手写，二者已经漂移过一次（`lb_quote` 副作用）。参考 Alpaca 的 tool registry + 无网络完整性测试。

### T0.1 抽出 `lib/tool-catalog.js` `M` `P0`
- 参考：Alpaca `tool_registry`；Longbridge MCP 按 quote/trade/fund 分组。
- 改动：把每个工具的 `name / group / risk / mutating / summary / args` 抽成数组；`index.js` 只保留 handler 映射，注册循环遍历目录生成。
- 验收：目录导出 24 条，`name` 唯一，`group` 属于固定枚举；启动注册数量与目录一致。
- 测试：新增 `test/unit/tool-catalog.mjs`（24 条、唯一性、枚举、必填字段）。

### T0.2 从目录生成 README 工具表 `S` `P0`
- 参考：Alpaca 的 docs 与 registry 一致性测试。
- 改动：`scripts/gen-tool-docs.mjs` 渲染工具表（名称 / 作用 / 副作用 / 组 / 风险），写入 `README.md` 标记区间；`--check` 模式只比对不写。
- 验收：`node scripts/gen-tool-docs.mjs --check` 无 diff；手改表格会被 CI 抓到。
- 测试：脚本自测（改一行 → 退出码 1）；`npm run check:docs`。

### T0.3 工具 schema 快照 `S` `P0`
- 参考：Alpaca 对工具契约的完整性校验。
- 改动：把 24 个工具的 JSON schema 落到 `test/tool-schema.snapshot.json`；`scripts/update-tool-snapshot.mjs` 显式刷新。
- 验收：未刷新时改 schema 测试失败，并打印新增/删除/类型变更摘要；刷新后通过。
- 测试：`test/unit/tool-schema.mjs`。

### T0.4 风险分级标注 `S` `P0`
- 参考：Alpaca 的 output risk classification。
- 改动：`risk ∈ none | local | orders`，`mutating: boolean`。映射：`lb_execute_ticket`/`lb_cancel_order` = orders+mutating；`lb_quote` = local（会撮合本地挂单）；`lb_propose`/`lb_review`/`lb_*_reset` 等 = local；查询类 = none。
- 验收：文档、面板徽标、MCP 注解共用同一枚举；`lb_quote` 不再被标成 none。
- 测试：目录测试里断言这三条关键映射。

### T0.5 `scripts/check-syntax.sh` `S` `P0`
- 改动：对 `index.js`、`lib/**`、`scripts/**`、`test/**` 跑 `node --check`；`package.json` 加 `check:syntax`。
- 验收：故意写坏一个文件时退出码 1 并指出文件。

---

## M1 工具暴露与权限（把「能下单」变成可关的能力）

> 现状：所有工具始终注册，`paperOnly` 一类开关不存在。参考 Alpaca `ALPACA_TOOLSETS` 与 Longbridge MCP `x-papertrading` 的「只能收紧」。

### T1.1 配置项 `toolExposure` `M` `P0`
- 改动：`lib/config.js` 增加 `toolExposure: 'full' | 'read-only' | 'custom'` 与 `toolsets: {quote, portfolio, order, config, intel, admin}`（custom 时生效）；`normalizeToolExposure()` 处理非法值（回落 `full` + warning）。
- 验收：旧配置无感升级；非法值不崩溃且面板可见 warning。
- 测试：`test/unit/config.mjs` 增 4 例（默认、只读、自定义、非法）。

### T1.2 注册期按组过滤 `M` `P0`
- 参考：Alpaca `ALPACA_TOOLSETS`。
- 改动：注册循环跳过未启用组；被禁用工具名集中登记，执行时返回 `[TOOL_NOT_EXPOSED] 工具 X 属于 Y 组，当前设置未开启；在设置页开启或改 toolExposure。`
- 验收：`read-only` 下模型看不到 `lb_execute_ticket`；直接调用给明确错误而非 `unknown tool`。
- 测试：黑盒 `test/blackbox/tools.mjs` 增「只读预设工具数变少 + 写工具报 TOOL_NOT_EXPOSED」。

### T1.3 只读预设白名单 `S` `P0`
- 改动：显式定义 `read-only` 允许集合（`lb_status`/`lb_quote`/`lb_positions`/`lb_orders`/`lb_brief`/`lb_pools`/`lb_performance`/`lb_outlook`/`lb_backtest` 等只读工具），其余全部关闭；`lb_pipeline`、`lb_allocate`、`lb_crew`、`lb_evidence`、`lb_forecast`、`lb_learn`、`lb_guard`、`lb_rebalance`、`lb_corporate_action`、`lb_paper_reset`、`lb_vault_seal` 一律不可见。
- 验收：只读预设下无任何 `mutating: true` 的工具可见；`lb_execute_ticket`、`lb_cancel_order` 等下单工具彻底不可见。
- 测试：`test/unit/tool-exposure.mjs` 断言集合快照。

### T1.4 `paperOnly` 收紧开关 `M` `P0`
- 参考：Longbridge MCP `x-papertrading`「can only narrow」。
- 改动：settings/env `paperOnly`；`lb_execute_ticket`、`lb_cancel_order` 在 `effectiveMode()` 为 `live`/`broker-paper` 时抛 `[PAPER_ONLY] 当前配置只允许本地模拟盘，本笔没有提交。`；工具参数不可覆盖；`lb_propose` 允许（不触达券商）。
- 验收：打开后券商端点调用次数为 0（测试注入 spy）；关掉恢复。
- 测试：`test/unit/paper-only.mjs` + 黑盒一次端到端拒绝。

### T1.5 权限矩阵快照 `S` `P1`
- 改动：`catalog × preset` 生成可见集合矩阵，落快照；预设改动必须显式刷新。
- 实现：`lib/tool-catalog.js` 的 `toolMatrix()` + `scripts/dump-matrix.mjs` → `test/tool-matrix.snapshot.json`；分组是 5 组（`market/trade/config/intel/admin`，见偏差 3）。
- 验收：矩阵覆盖 3 预设 × 5 组；新增工具未归类时测试失败。

### T1.6 设置页 UI `M` `P1`
- 改动：`ui/pages/SettingsPage.js` 增加「工具暴露」区：预设单选 + 自定义组开关；保存走 `action` 路由并回显 `snapshot.toolExposure`。
- 验收：`test/panel.mjs` 渲染通过；切换后快照字段变化正确。
- 测试：面板渲染 + 路由写回。

### T1.7 文档 `S` `P1`
- 改动：README 增「工具暴露与权限」小节；新增 `docs/security.md` 权限矩阵与威胁模型（谁能调、能造成什么副作用）。

---

## M2 响应裁剪与 token 经济

> 现状：`lb_quote` 20 个标的、`lb_positions` 全量字段、`uiSnapshot` 很大。参考 Longbridge MCP 的 `_jq` 裁剪与输出 schema。

### T2.1 `pickFields()` 工具函数 `S` `P0`
- 改动：`lib/format.js` 增加 `pickFields(value, paths)`：dot 路径、数组逐项投影、未知路径抛 `[UNKNOWN_FIELD]` 并列出最近似字段（最多 20）。
- 验收：嵌套/数组/缺失字段行为固定；错误可读。
- 测试：`test/unit/format.mjs` 增 8 例。

### T2.2 `lb_quote` 增加 `fields` `S` `P1`
- 改动：schema 加 `fields: string[]`；默认全量保持兼容；裁剪后仍保留 `source` 与 `truncated` 元信息。
- 验收：`fields=['lastDone','changePct']` 输出仅含这两项 + 元信息；未知字段报错。
- 测试：工具黑盒一条（stub 行情）。

### T2.3 `lb_positions` / `lb_orders` 增加 `fields` + `limit` `S` `P1`
- 改动：orders 默认 20 条、`detail` 例外；positions 支持字段裁剪。
- 验收：超限时明确 `truncated: true, returned, total`，不静默截断。

### T2.4 `lb_brief` 增加 `detail` `S` `P1`
- 改动：`detail: 'brief' | 'full'`，默认 `brief` 不含逐仓明细；面板用 full。
- 验收：`scripts/measure-output.mjs` 记录两种模式字节数，brief 至少小 40%。
- 测试：字节对比写入测试输出。

### T2.5 大响应统一守卫 `S` `P1`
- 改动：抽取 `MAX_TOOL_BYTES` 与 `truncateList(rows, limit)`；所有列表型输出统一带 `truncated/returned/total`；candles 超限截断并提示用 `count` 收窄。

### T2.6 MCP 工具注解 `S` `P2`
- 改动：若 `dsh-tools` 支持 `readOnlyHint/destructiveHint` 则写入；不支持则在目录里保留字段并记录差异（先查 `dsh-doc`）。
- 验收：`lb_execute_ticket` 标 destructive；`lb_quote` 标只读但注明本地副作用。

### T2.7 `docs/token.md` `S` `P2`
- 改动：说明哪些工具支持裁剪、默认体积、推荐调用方式（先 brief 再 detail）。

---

## M3 审计与可观测

> 现状：有 `audit(auditFile, …)` 的散点记录，但没有统一的工具调用账本与脱敏。参考 Longbridge MCP 的指标与日志脱敏。

### T3.1 `lib/audit.js` 调用账本 `M` `P1`
- 改动：环形缓冲（内存 500 条）+ JSONL 追加（复用 burn-journal 的追加/轮转模式），字段 `{at, tool, group, ok, code, ms, mode, pipelineId, bytes, slow}`；单文件上限 2 MB 轮转。
- 验收：失败调用也记录；进程重启后账本可读；轮转不丢最近记录。

### T3.2 统一埋点 `S` `P1`
- 改动：在 `lib/tooling.js` 的 `tool()` wrapper 中计时、抓错误码、估算字节；不改变现有错误透传语义。
- 验收：成功/失败各一条；`[CODE]` 错误码被提取而非整句。
- 测试：`test/unit/audit.mjs`（fake clock）。

### T3.3 `lb_status` 暴露审计 `S` `P1`
- 改动：`lb_status` 增 `audit: {recent: 最近 5 条, counters: {calls, errors, byTool}}`；面板 overview 增「调用审计」卡片。
- 验收：计数与实际调用一致；面板渲染测试。

### T3.4 全链路脱敏 `M` `P0`
- 改动：`lib/format.js` 或新 `lib/redact.js` 实现 `redact(value)`：按 key（`token/appKey/appSecret/accessToken/authorization/cookie`）与值模式（`Bearer …`、长 base64、`sk-…`）替换为 `***`；错误串、audit、日志写入前统一过一遍。
- 验收：用假密钥跑一遍，任何输出/日志不含明文；已知 key 白名单不放宽。
- 测试：`test/unit/redact.mjs` 10 例（嵌套对象、数组、错误消息、URL query）。

### T3.5 错误码提示补全 `S` `P1`
- 改动：`explainError` 为新码补一句可执行建议（`TOOL_NOT_EXPOSED`、`PAPER_ONLY`、`UNKNOWN_FIELD`、`PROTECTION_ACTIVE`、`BROKER_UNCONFIRMED`）。
- 验收：每个新码都有测试断言文案包含「怎么办」。

### T3.6 慢调用标记 `S` `P2`
- 改动：`ms > 2000` 时 `slow: true` 并在 `lb_status` 提示；连续 3 次慢调用给一次面板 banner。

---

## M4 订单生命周期与对账

> 参考 Nautilus 的显式状态机与「外部活动」处理。现状：票据状态散落在 `tickets.js` 与 `index.js`，券商 orderId 主要记在 live journal，缺幂等与提交后确认。

### T4.1 `lib/ticket-state.js` 纯状态机 `M` `P1`
- 改动：`proposed → approved → consumed / expired / revoked / unconfirmed` 唯一合法转移；`consumeTicket`、审核、过期清理全部委托；非法转移抛 `[TICKET_STATE]`。
- 附：每个工具响应附带 `state + allowedNextActions`（state token），模型不用猜下一步。参考工作流引擎的显式状态机。
- 验收：转移表全覆盖；现有测试不改语义通过。
- 测试：`test/unit/ticket-state.mjs`。

### T4.2 回写 `brokerOrderId` `S` `P1`
- 改动：`lb_execute_ticket` 成功后把券商 `orderId`、`submittedAt` 写回票据/交易记录；重复执行返回「已执行，brokerOrderId=…」而不是重新提交（先核对 live-journal 现有字段，能复用就复用）。
- 验收：重复调用不再触达券商；票据可凭 id 查到券商单号。
- 测试：单测 + 黑盒（stub trade context）。

### T4.3 `clientRequestId` 幂等 `M` `P1`
- 改动：`lb_propose` 可选 `clientRequestId`；同 id 5 分钟内返回原票据；参数不同则 `[IDEMPOTENCY_MISMATCH]`；存 `paper.json` 或独立小文件。
- 验收：网络重试不会产生第二张票；参数漂移明确报错。
- 测试：`test/unit/idempotency.mjs`。

### T4.4 write-ahead + 只查不重试 `M` `P1`
- 参考：Nautilus execution client 的 `ack / rejected / unknown` 分离；支付系统 outbox 模式。
- 改动：提交前先落 journal 并标 `SUBMITTING`；提交后进入 `UNKNOWN`，**超时只查询、不自动重发**；3 秒查一次委托，查不到则附 `[BROKER_UNCONFIRMED] 已提交但券商委托列表暂未返回，稍后用 lb_orders 核对；不要重复提交。`，票据标 `unconfirmed`。
- 验收：不重复提交；确认后转 `accepted`；崩溃后靠 journal + remark 恢复。
- 测试：stub 返回空列表 → 警告；返回订单 → 正常；超时路径零重发。

### T4.5 孤儿单检测 `M` `P2`
- 改动：券商委托 remark 为 `lbt:<ticketId>` 但本地无对应票据（journal 丢失/已过期）→ 列入 `lb_status.orphans`；只报告，绝不自动撤。
- 验收：手工造 2 条孤儿单能列出；有票据的不误报。

### T4.6 撤单部分成交语义 `S` `P1`
- 改动：`lb_cancel_order` 返回 `{canceled, filled, remaining}`；撤销成功后回滚未成交名义额度（核对现有 `unbumpDaily` 调用是否覆盖，缺则补）；已成交部分保留记录。
- 验收：部分成交撤单后额度、持仓、佣金三者对得上。
- 测试：单测 + 黑盒。

### T4.7 对账边界补测 `S` `P1`
- 改动：`test/unit/reconcile.mjs` 增 5 例：只有 remark 无 orderId、重复 remark、成交后迟到回报、时间戳时区偏移、票据已删除但券商单仍在。

### T4.8 状态文件损坏恢复 `S` `P2`
- 改动：`lib/state.js` 已有 tmp+rename 与 recovered 路径；补截断 JSON、空文件、只读目录三种测试，并在启动 banner 显示「已从备份恢复」。
- 验收：损坏文件不会让插件启动失败；用户能看到恢复提示。

### T4.9 启动对账闸 `M` `P1`
- 参考：Nautilus 启动时先 reconciliation 再让策略运行。
- 改动：插件启动与模式切换后各跑一次 reconcile；未解决意图数 > 阈值（默认 0）时，`lb_propose` 开仓返回 `[RECONCILE_PENDING] 有 N 笔意图还没对上券商委托，先处理或重跑对账；平仓与撤单不受影响。`；阈值可配置。
- 验收：未解决时不阻断平仓；解决后自动恢复；状态可在 `lb_status` 看到。
- 测试：`test/unit/reconcile-gate.mjs` + 黑盒一条。

### T4.10 审批绑定快照摘要 `S` `P1`
- 改动：`lb_review` 签票时把 `intentId + snapshotHash + limits + expiresAt` 做 HMAC，写进票据；`lb_execute_ticket` 重新计算并比对，不一致抛 `[TICKET_DIGEST_MISMATCH]`（现有字段被改/快照被替换的兜底）。
- 验收：手改票据字段无法执行；正常流程无感。
- 测试：`test/unit/tickets.mjs` 增 2 例（篡改票、篡改快照）。

### T4.11 现金对账 `S` `P1`
- 改动：用 fills 流水独立推算现金与持仓，与 `paper.json` 快照比对；差异列入 `lb_status.cashCheck`，只报告不自动修。参考 Nautilus 的 portfolio 从 fills 派生。
- 验收：人工造一笔漏记成交能检出差异；正常账本零差异。
- 测试：`test/unit/cash-check.mjs` 3 例。

---

## M5 Watchdog 保护策略（借鉴 freqtrade protections）

> 关键设计判断：本插件**不会自动开仓**，自动动作只有「平仓」。因此 protections 的主战场是 `lb_propose` 的开仓闸，而不是 watchdog 的平仓动作；平仓必须永远放行。

### T5.1 配置 schema `S` `P1`
- 改动：`watchdog.protections = { stoplossGuard: {enabled:false, lookbackHours:24, tradeLimit:3, stopMinutes:120}, maxDrawdown: {enabled:false, lookbackDays:7, limitPct:10, stopHours:24}, cooldown: {enabled:false, minutes:30} }`；默认全关（避免行为突变）；`normalizeProtections()` 做边界校验。
- 测试：`test/unit/watchdog.mjs` 增边界（负数、超大值、缺省）。

### T5.2 纯函数 `evaluateProtections()` `M` `P1`
- 参考：freqtrade 四个 protection 的参数模型。
- 改动：输入 `{now, closedTrades, equityCurve, config, state}`，输出 `{active: [{scope, reason, until}], nextState}`；支持全局与单标的；`unlock_at` 语义简化为 `until` 时间戳。
- 三态熔断：`CLOSED → OPEN(until) → HALF_OPEN`；半开只允许减仓，解锁时间持久化。
- 测试：15 例（触发/未触发/刚好等于阈值/到期/叠加/单标的隔离/空数据）。
- 验收：不读写文件、不取当前时间，全部由参数注入。

### T5.3 提案闸接入 `M` `P1`
- 改动：`lb_propose` 在管线/敞口检查后加 `activeProtections(symbol)`；开仓拒绝 `[PROTECTION_ACTIVE] 触发原因 …，X 分钟后再试；平仓不受影响。`；`riskReducing`（已有）直接放行。
- 同时接入数据新鲜度与交易时段：决策带 `quoteAt`，超过 `maxQuoteAgeMs` 或非交易时段直接拒绝，不拿旧价算敞口（`sessionFor` 前移到提案阶段）。
- 验收：止损冷却期内新开仓被拒；平仓成功；到期后恢复。
- 测试：`test/unit/pools.mjs` 或新文件 + 黑盒 `test/blackbox/protections.mjs`。

### T5.4 状态持久化 `S` `P1`
- 改动：活跃保护状态写 `paper.protections`（或 state 顶层），随重启恢复；时钟用注入的 `now`。
- 验收：重启后冷却仍在；过期自动清理。

### T5.5 面板展示与配置 `M` `P2`
- 改动：`ui/views/overview/guard.js` 增「保护策略」区块（激活原因/解锁倒计时）；设置页增加开关与数值。
- 验收：面板渲染测试；配置写回快照。

### T5.6 事件审计 `S` `P2`
- 改动：触发/解除写 `audit`（T3.1）；`lb_outlook` 不把保护触发计入交易业绩。

### T5.7 黑盒全流程 `M` `P2`
- 改动：种子 3 笔止损成交 → `lb_propose` 新仓被拒 → 平仓通过 → 推进 fake clock 解锁 → 新提案成功。
- 验收：4 条断言全绿。

### T5.8 `docs/protections.md` `S` `P2`
- 改动：语义、默认值、与 freqtrade 参数对照、已知限制（无自动开仓，因此是提案闸而非交易锁）。

---

### T5.9 结构化 pre-trade 决策记录 `M` `P1`
- 改动：`preTradeCheck(intent, ctx)` 一次算完全部闸门（管线/白名单/额度/敞口/保护/报价新鲜度/时段），返回 `{allow, code, reasons[], warnings[], checks[]}`；拒绝时把整份决策写进 `audit` 事件 `trade.rejected`，模型与用户看到全部原因而不是第一条。
- 验收：一笔被 3 条规则同时拒绝的单，响应与审计都包含 3 条；放行时 `checks` 留档。
- 测试：`test/unit/pre-trade.mjs`。

## M6 回测 / 模拟 / 实盘一致性

> 参考 Nautilus「Backtest and live differences」：把差异写成文档和测试，而不是靠口头约定。

### T6.1 `docs/parity.md` `M` `P1`
- 改动：三维矩阵 `paper / broker-paper / live` ×（价格来源、成交模型、费用、汇率、手数、涨跌停、T+1、公司行动、对账、时区）；每格标「一致 / 已知差异 / 未验证」。
- 验收：§里每个「已知差异」都能链接到代码位置或测试。

### T6.2 `test/parity.mjs` `M` `P2`
- 改动：同一条 `propose→review` 输入在 paper 与 broker-paper（注入 fake TradeContext，若无法离线启动券商分支则用单元层 fake）下比较规范化字段（symbol/side/qty/lot/currency/notional/verdict）。
- 验收：差异只允许出现在文档列出的字段；新增差异测试失败。

### T6.3 撮合模糊测试 `M` `P2`
- 改动：`test/fuzz.mjs` 固定 seed 生成 200 组盘口/成交量/委托，断言不变量：成交量 ≤ volume×rate、现金非负、持仓 ≤ 可用、无超卖、lot 对齐。
- 验收：跑 200 组 < 5 秒；失败时打印最小复现输入。

### T6.4 回放脚本 `M` `P2`
- 改动：`scripts/replay.mjs` 读 candle JSON + 固定时钟回放 paper 一日，输出成交与结余；提供一份手算样例做基准。
- 验收：重复运行结果字节级一致。

### T6.5 费用/滑点单一来源 `S` `P2`
- 改动：核对 `lb_backtest` 与 paper 撮合是否共用 `lib/costs.js` 常量；不共用则收敛。
- 验收：同一笔成交在两条路径的费用一致（单测）。

### T6.6 测试文档更新 `S` `P2`
- 改动：`docs/testing.md` 增「一致性层（parity/fuzz/replay）」，更新层数与计数。

---

## M7 文档与发布

### T7.1 CHANGELOG 拆分 `S` `P1`
- 改动：`FIXES.md` 保留缺陷记录；新增 `CHANGELOG.md` 记版本特性；0.13.0 条目列出 M0/M1 改动。

### T7.2 `docs/security.md` `M` `P1`
- 改动：模式与限额、确认码、`paperOnly`、工具暴露、审计、凭据（vault/DPAPI）、HTTP 同源校验（现有 `server.js` 已做 Origin↔Host + JSON content-type + 鉴权前置，文档化并补测试）。

### T7.3 文档导航 `S` `P2`
- 改动：README 顶部加 Docs 表，链到 architecture / business-model / modules / testing / parity / protections / security / roadmap。

### T7.4 统一检查命令 `S` `P1`
- 改动：`package.json` 加 `check`（syntax + docs + schema + unit）与 `coverage:gate`（阈值：lib 整体 ≥ 70%，新文件不得 0 覆盖）；`npm test` 保持现状不缩水。

### T7.5 发布说明模板 `S` `P2`
- 改动：`docs/release.md` 模板：行为变化 / 迁移步骤 / 新增错误码 / 测试数字。

---

## M8 结构拆分（独立 track，进行中）

> 来源：`长桥交易插件-第三轮复审与-index拆分方案-2026-11-28.md` 的 Phase 3 尾巴与 Phase 4–7。与 M0–M7 的能力验收分开：这里**只做行为不变的搬迁**，不改工具名、输出、错误码与面板交互。

进度（2026-11-29）：已抽出 76 个 `lib/` 模块（rows、live-intent-view、order-shape、quote-source、ui-errors、order-format、labels、fill-summary、broker-status、session、refusal、quote-map、limits-format、watchdog-symbols、ledger-view、risk-reduction、trade-plan、sizing-lines、confidence-lines、pending-commitments、pipeline-view、pool-view、pipeline-timeline、panel-rows、protection-view、confidence-trade、proposal-gate、watchdog-block、pool-quota、order-notional、evidence-view、pending-tickets、live-sync、credentials-hint、confidence-eval、market-price、live-outcome、broker-remark、order-tracking、broker-cache、broker-holdings、position-pricing、live-account、broker-views、paper-orders、market-sessions、learning-view、limits-view、fx-view、guard-view、mode-switch、tool-args、performance-report、outlook-report、learning-report、guard-params、rebalance-view、account-view、performance-panel、pools-panel-view、pipeline-detail-parts、panel-summaries、pipeline-patch、pipeline-delete、position-close、panel-cancel、forecast-pricing、allocate-input、quote-feed、symbol-names、panel-actions、exposure-view、snapshot-reconcile、live-submit、paper-limits-reset、mode-commit），`index.js` 3,803 行（起点 7,560，降 50%），白盒 1,719/166、黑盒 85/14、自有代码覆盖率 96.7%；**T8.3 handler 迁移**进行中（`lib/tools/vault-seal.js`、`paper-reset.js`、`corporate-action.js`、`cancel-order.js`、`backtest.js`、`evidence.js`、`forecast.js`、`pipeline.js`、`crew.js`、`pools.js`、`performance.js`、`quote.js`、`brief.js`、`positions.js`、`orders.js`、`status.js`、`guard.js`、`rebalance.js`、`outlook.js`、`learn.js`、`allocate.js`、`review.js` 已迁出，schema/输出不变），**T8.3 进度：22/24**；组合根仍余 **约 60 个闭包**（`uiSnapshot` 组装、`lb_propose` / `lb_execute_ticket` 两个 handler、live 提交/对账尾段等）。T8.5 已完成：`test/architecture.mjs` 禁止 `lib/` 反向 import 组合根、禁止工具模块自行注册、校验每个 `lib/tools/*.js` 都被 index 引用、`index.js` 行数预算 3,803；`check:arch` 已接入 `npm run check`。T8.1–T8.5 已开工（git 基线 42f3b3a）。**Round 80 诚实收口（2026-11-30）**：T8.1 `lib/runtime.js`、T8.4 `lib/snapshot.js` 未开始；T8.3 尚余 `lb_propose`、`lb_execute_ticket` 的 handler 主体（execute 的五个阶段已拆到 `lib/exec-*.js`，注册与尾部仍在组合根）；T8.2 的券商调用已通过 `lib/exec-live.js` / `lib/broker-*.js` 迁出主体。这些是明确欠账，不计为完成。

前置：`git init` + 基线 commit；每阶段单独 commit；每阶段结束跑 `npm test`（数字不得下降），并在真实 GUI 冒烟「交易」四个视图。

### T8.1 Phase 3 收尾：`lib/runtime.js` `M` `P1`
- 改动：先把 `pools` 的整体替换改成 store setter，再把 runtime 组装迁到 `lib/runtime.js`；`index.js` 只保留插件入口与注册接线。

### T8.2 Phase 4：live broker 迁移 `L` `P1`
- 改动：live 提交/撤单/持仓/对账调用与凭据解析移出 `index.js`；`lib/live-journal.js`、`lib/reconcile.js` 的契约与黑盒用例保持不变。

### T8.3 Phase 5：工具 handler 迁移 `L` `P1`
- 改动：按 catalog 分组把 24 个 handler 移到 `lib/tools/*`（market/trade/config/intel/admin），`index.js` 只保留注册表；工具名/顺序/输出/错误码不得变化，schema 快照差异必须为零。

### T8.4 Phase 6：面板接线拆分 `M` `P2`
- 改动：`uiSnapshot` 与 HTTP 路由按模块拆到 `lib/snapshot.js`；面板四视图冒烟通过。

### T8.5 Phase 7：边界与架构测试 `M` `P2`
- 状态：**已完成（2026-11-29）**——`test/architecture.mjs` 4 checks；`index.js` 预算 4,182 行（当前 4,182）。
- 改动：新增 architecture test（禁止 `lib/*` 反向 import `index.js`、约束模块依赖方向、`index.js` 行数预算逐阶段下调），补计划书列出的边界场景；完成后接入 `npm run check`。

---

## 建议执行顺序（2026-11-29 已按此执行完毕，保留作历史记录）

**Sprint 1（约 5 天，P0）**：T0.1 → T0.4 → T0.2/T0.3 → T1.1 → T1.2/T1.3 → T1.4 → T3.4 → T0.5。
产出：单一工具目录、文档与 schema 自动校验、只读预设、paper-only 开关、全链路脱敏。

**Sprint 2（约 5 天，P1）**：T4.1 → T4.2 → T4.3 → T4.6 → T5.1 → T5.2 → T5.3 → T5.4 → T1.6/T1.7 → T7.1/T7.2/T7.4。
产出：票据状态机与幂等、保护策略闸、设置页、安全与变更文档。

**Sprint 3（P2）**：T2 余项、T3 余项、T4.4/T4.5、T5.5–T5.8、M6 全部。

## 非目标（明确不做）

- 不照搬 Longbridge MCP 的 204 个细粒度工具——聚合工具 + 面板是你的差异点。
- 不做公网暴露/远程访问；本地 GUI 的绑定面保持现状。
- 不重写为 Rust 引擎；Nautilus 只借架构与文档方法。
- 不引入自动开仓；protections 只作为提案闸与平仓告警。

## 验收总则

1. 每个任务必须带**测试**或**可执行检查**，否则不算完成。
2. 行为变化必须同时更新 README/docs 与 `FIXES.md`/`CHANGELOG.md`。
3. 新增错误码必须同时进 `explainError`、`docs/security.md`、黑盒断言。
4. 任何涉及券商端点的改动，必须能在无凭证环境用 stub 跑通单元/黑盒层，并在 `FIXES.md` 标注「静态/离线验证」范围。
