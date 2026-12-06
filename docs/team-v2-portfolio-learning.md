# Longbridge Trader v2 — 本地模拟盘恢复与学习

本版基于 `longbridge-trader-v2-portfolio-learning.zip`，包版本保留 0.13.0。受管团队使用单进程本地 paper 模拟盘，沿用 25 个 Agent 工具。数据库升级保留已有团队、轮次和意图记录。

## 1. 多团队共享限制（已接入实际执行链）

- `lib/team/portfolio.js` 严格解析 `teamPortfolioPolicy`，按币种限制已配置受管 Spec 名义资本总额；只接受 HKD/USD、启用轮次协议的 Spec。一个币种不与另一币种加总。已有管线白名单及额度检查继续生效。
- **迁移行为变更：** 不配置政策时，最多一个受管团队可激活、一个轮次可运行；若旧数据库已有多个 active 团队，启动时全部暂停，待人工选择。普通非受管管线不受此计数限制。要使用多个受管团队，必须配置政策并由面板人工批准。
- 新政策或提高 generation 的任何政策变更在启动时登记 `pending` 并暂停所有 active 受管团队、废弃旧轮次；摘要与审批值必须一致。旧 generation 不能覆盖新政策。移除政策进入 `removed`，保留停火，不自动回到默认；恢复相同政策需再次审批，替换政策需提高 generation。审批只允许现有 Host 已鉴权面板动作，绝不通过 Agent 工具授权。
- `team_portfolio` 表保存政策 generation、摘要、规范化政策及状态。`store.activate` 事务限制 active 数量；`cycles.start` 事务限制 running 数量；`store.reserve` 同一 `BEGIN IMMEDIATE` 事务计算该币种、该交易日所有受管意图的数量和名义金额（包括 reserved/unknown/rejected/completed），共享日额度不足拒绝，不自动退还额度。继续保留团队自身限额、轮次 fencing 和票据绑定。注意：这不是账户级总风险、实时市值、最大亏损、跨币种 FX、或真实券商持仓归因；现有保护性退出不通过普通受管订单计数，非受管管线也不计入共享额度。
- 并发测试覆盖不同 SQLite 连接的顺序竞争及共享事务约束，不等价于多插件进程共享一个 JSON 撮合账本；严禁在多个进程中写同一 paper 账本。未完成 3/10 团队长期压力测试。

配置示例（也见 `teams/example.portfolio.paper.json`）：

```yaml
teamPortfolioPolicy:
  generation: 1
  maxActiveTeams: 2
  maxConcurrentCycles: 1
  currencies:
    HKD:
      maxConfiguredCapital: 120000
      maxDailyNotional: 9000
      maxDailyOrders: 3
```

`maxConfiguredCapital` 是所有当前已配置受管团队名义承诺，不是实时账户敞口。保留原有人工批准的风险参数，预算必须与真实模拟账户资金匹配。政策审批不会自动激活团队。

## 2. 账本恢复与样本归因

- 普通票据从 SQLite 预留取得 `teamIntentKey`。Guard 和 Watchdog 通过内部入口写入 `teamProtection`，记录事件 ID、触发原因和来源。受管 `lb_guard apply` 使用宿主配置的阈值；调用者自定义阈值仅用于扫描。既有保护性减仓可在团队暂停时按规则触发。
- 启动、激活、开轮和受管订单入口检查账本。文件损坏、历史成交缺失、未决意图和有键无来源的成交阻止新轮次。受管账本解析或写入失败后保持停火，先核对原文件或恢复同一时点的备份，再重启。受管账本停用全账本重置工具。
- 成交写盘后确认中断时，可在面板预览对账。已保存的本地成交或拒单必须与新意图的订单 ID、管线、方向、数量和授权时间等事实匹配。暂停团队后确认预览摘要，SQLite 在一个事务内保存结案和审计事件。重复提交同一确认返回原结果。历史未决意图若没有足够证据，继续停火并人工核查。
- 学习重放按可核实的空仓边界划分。保护性退出保留真实费用和盈亏，样本包含事件来源。历史缺少归因的成交可隔离在自己的区段。数量无法重建时暂停该标的后续采样。跨配置版本、企业行动及失败轮次的区段仍保留排除原因。
- Team Spec 可声明 `strategy: { version, digest }`，其中 `digest` 为资产 SHA-256。声明会进入 Spec 摘要，变更时须按新 generation 重新批准。此前未声明版本的团队保留原摘要。策略摘要随新意图和观察实验保存，宿主实际加载的资产仍须独立核验。
- 观察实验绑定配置摘要、可选策略声明和未来时间窗口。留出样本在 24 小时间隔后开仓并须在窗口内平仓。手动评估后可确认摘要并冻结，也可在登记时选择到期自动评估并冻结。自动任务保存在 SQLite，宿主重启后继续处理。数据质量阻断时每 15 分钟重试，样本不足会如实标记。冻结结果包含实际样本、数据摘要、统计口径、时间和版本。实验结果维持观察用途。

## 3. 操作顺序

1. 停止原插件、调度。备份原插件、DSH 配置、pipeline/crew/state/paper/audit、提案键及 `<stateFile>.teams.sqlite` 和存在的 `-wal`/`-shm`。未知订单不得通过删除记录解决。
2. 在隔离本地模拟环境解压新插件。确认 DSH Node 支持 `node:sqlite`，不要修改 `mode` 为 broker-paper/live。Windows 原生 SDK 仍为原包版本。
3. 单队可以不设置新政策，沿用已批准的 Runtime Spec。多队每个 Spec 需启用轮次协议、标的隔离、对应真实已有管线；准备 JSON 数组（不是单个 Spec），使用只读预检：

```bash
node scripts/teamctl.mjs batch-plan --specs teams-array.json --pipelines /path/to/pipelines.json --portfolio teams/example.portfolio.paper.json
```

输出 `blocked`/`unverified` 是正常的，表明 DSH 调度未核实；可检查名义资本、白名单、重复 ID、交易窗口、政策摘要等。它不会写文件或创建 schedule。
4. 把审核后的配置放入 DSH 插件配置 `teamPilotSpecs` 和可选 `teamPortfolioPolicy`。重启，自动补齐 SQLite 表。若已有政策不要降低 generation；不擅自增加额度。组合政策 pending 时在「团队管理」核对政策摘要和全部限制，点击「人工批准共享模拟额度」。
5. 分别在面板创建/核对 pipeline/crew（现有 HUMAN_ONLY 边界不变），激活第一个团队。开轮、测试拒单、撮合、结束轮次并检查账本。再激活第二队，核对并发轮次限制和共享额度，不得直接扩到十队。保持保护退出及 Supervisor 行为。
6. 在团队管理点击「学习报告」，查看实际数据质量和已结算样本。点击「登记观察实验」输入标签、未来 ISO 含时区的开始时间和结束时间，经人工确认；登记时可选择自动评估。手动评估时从「实验清单」复制 ID，结束后点击「评估已结束实验」，核对后点击「冻结实验结果」。
7. CLI 离线报告需要停止插件后取得同一时点的 SQLite 和 paper 备份；`--offline-backup` 是操作者确认，不自动验证跨文件原子快照。

```bash
node scripts/teamctl.mjs portfolio-status --db /backup/state.json.teams.sqlite
node scripts/teamctl.mjs learn-report --pipeline PL000010 --db /backup/state.json.teams.sqlite --paper /backup/paper.json --offline-backup
node scripts/teamctl.mjs experiments --pipeline PL000010 --db /backup/state.json.teams.sqlite
node scripts/teamctl.mjs experiment-report --pipeline PL000010 --db /backup/state.json.teams.sqlite --paper /backup/paper.json --offline-backup --digest APPROVED_64_HEX_DIGEST --cutoff 2027-01-01T00:00:00Z
node scripts/teamctl.mjs experiment-evaluate --pipeline PL000010 --db /backup/state.json.teams.sqlite --paper /backup/paper.json --offline-backup --id REGISTERED_ID
node scripts/teamctl.mjs experiment-result --pipeline PL000010 --db /backup/state.json.teams.sqlite --id REGISTERED_ID
node scripts/teamctl.mjs paper-recovery-plan --pipeline PL000010 --db /backup/state.json.teams.sqlite --paper /backup/paper.json --offline-backup
```

CLI 全部只读。若团队因账本问题停火，在「团队管理」点「预览账本对账」，仅在出现可核实的结案项时确认对账。结案后仍须由操作员重新激活。

## 4. 宿主边界

DSH 公共工具目录描述的定时任务会向会话投递消息，并可能在崩溃后重复投递。接入本插件的开轮权限仍需要绑定可信的调度身份、去重键与轮次租约，并在实际宿主测试重启和恢复。当前部署状态仍显示 `unverified`，组合风险范围限于受管本地模拟预算。策略基线、Shadow／Canary 和发布回流也仍待实现。

[DSH 调度工具文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-catalog.md#deepseek-aidsh-tool-schedule)

## 5. 回归用例

`test/blackbox/team-integrity.mjs` 覆盖真实插件路由和工具、模拟成交确认中断、暂停后对账、错误账本保留、退出归因及重启后自动评估。此测试使用假行情与假宿主鉴权，以零券商提交为验收条件。原生 SDK 仍随包提供 Windows x64 版本。
