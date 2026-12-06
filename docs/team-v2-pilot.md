# Longbridge Trader v2 pilot — 实施与验收说明

## 1. 交付范围
基于原插件 0.13.0 增量修改，包内保留原有交易内核、25 个 Agent 工具和 Windows SDK。此包是本地 paper 试点预览，不是完整 v2 或生产发布。默认 `teamPilotSpecs: []`，不自动激活任何团队。未连接真实券商、未在真实 DSH 宿主部署。原始 ZIP 未改动。

| 原方案阶段 | 本次交付 | 待完成 |
|---|---|---|
| A 交易内核修复 | 未决订单保留、提案幂等、最终权限复查、精确对账、清除文档明文凭证 | 实际凭证轮换、券商跨日历史与账户级对账验证、提交与权限变更的全面并发验证 |
| B 安全底座 | 严格试点 Spec、SQLite 事务、额度预留、暂停/激活、接入本地 paper 执行入口、配置版本和逻辑时隙 | DSH 可信角色身份、独立 Kill Switch、完整全局风险、券商幂等、止损止盈硬门禁、未知意图人工恢复工具 |
| C 部署自动化 | 只读 teamctl plan/status、管理面板审批与暂停 | apply/reconcile/rollback、DSH Provisioner、自动创建 schedule |
| D 单团队运行 | 市场时段、逻辑时隙、单轮额度 | 完整轮次租约、ContextPack、角色恢复、Supervisor、真实定时循环 |
| E 多团队扩容 | 试点禁止重叠标的，拒绝跨管线持仓 | 组合风险、容量压测、跨账户/团队归因 |
| F L4 | 保留原学习能力，受管试点禁止 Agent 自行 apply/revert | Episode 实验、Shadow/Canary、审批发布、共享知识 |

## 2. 主要修改文件
- `index.js`: 持久化提案键、票据及最终授权复查、试点配置注册与执行入口、管理面板动作、对账范围。
- `lib/idempotency.js`: 按键独占文件创建，指纹冲突拒绝；崩溃留下 pending 阻断，不自动释放；只覆盖提供 clientRequestId 的提案请求，不等于券商 exactly-once。
- `lib/live-journal.js`, `lib/state.js`: 未决订单不会因 500 条上限或年龄被淘汰。
- `lib/reconcile-match.js`, `lib/reconcile.js`, `lib/live-sync.js`, `lib/snapshot-reconcile.js`: 精确标记、标的/方向/数量、歧义拒绝、场所隔离；不能推断已验证跨日历史订单或真实账户归属。
- `lib/exec-live.js`: 未知提交结果回调接入，最终权限复查后提交。
- `lib/team/spec.js`, `store.js`, `pilot.js`: 试点配置、数据库和本地撮合硬门禁。
- `lib/tools/crew.js`、`lib/tools/learn.js` 与管理入口：受管团队权限限制（具体接线见 index.js）。
- `ui/pages/CrewsManage.js`, `ui/pages/TradePage.js`, `client.js`: 试点管理视图及前端构建产物。
- `scripts/teamctl.mjs`, `teams/example.paper.json`: 只读预检、状态查询和示例。
- `test/unit/team-pilot.mjs`, `test/blackbox/team-pilot.mjs`: 新增回归测试；另更新旧测试中对保留和匹配的预期及跨平台导入路径。

## 3. 试点安全边界
- 仅 `paper`（插件本地模拟撮合），禁止 broker-paper/live 的受管订单；不自动切换真实交易。
- 只允许白名单、整股、MO 市价单即时模拟成交；不支持挂单或新增空头；卖出不得超过团队现有持仓。
- 单笔/日名义额度、单日次数、逻辑时隙次数、持仓成本资本限制、理由和证据数量、市场时段与行情年龄均为执行程序检查。仅以抓取时间冒充行情时间的 quote 被拒绝。持仓成本限制不是实时市值或账户级风险。
- SQLite 使用事务预留；未知/未完成意图阻断新增订单，重启保留；失败尝试可能占用次数，属于保守行为。没有自动清除 UNKNOWN 的工具，发生后应暂停并由维护者核对审计和本地账本，不直接删除数据库。
- 配置变化、移除、暂停、到期和模式不符阻断受管执行。管理面板激活必须有匹配摘要、已启用的 crew、既有管线、无存量挂单；默认暂停。现有保护性减仓路径需单独核查，不保证所有保护场景均已通过测试。
- crew token 仍是旧版共用凭证，不等于可信的 DSH 角色身份。未完成密钥托管和 RBAC。原始上传包出现明文 token，应在可信面板轮换，清理旧文档、会话及历史。交付包未包含 `.git`；不要把 token 复制到聊天或日志。
- 旧版未受管管线不自动获得试点额度；建议在独立 paper 环境验证。禁止以删除试点数据库或直接编辑运行文件绕过审批。

## 4. 安装与验收步骤
1. 在原 DSH 环境先暂停自动调度并停止插件，备份旧插件、配置、pipeline/crew/state/paper/审计文件及原有券商配置。不要在实盘环境直接替换。保留可回退版本。
2. 解压 ZIP，将 `longbridge-trader/` 放入隔离开发环境。继续使用原项目的依赖安装与 DSH 插件加载流程，真实宿主和 SDK 版本需现场验证。
3. 验证 DSH 所用 Node 运行时支持 SQLite：`node -e "console.log(process.version, !!require('node:sqlite').DatabaseSync)"`。本次使用 Linux Node 22.16；SQLite 在该版本有 experimental warning。实际宿主可能使用不同 Node。
4. 从 `teams/example.paper.json` 复制一份试点 Spec，填入通过管理面板创建的实际管线 ID、资金、币种、池、标的、限额与未来的试点到期时间。示例数值非生产参数；必须人工确认，不将完整 v2 YAML 直接复制进来（试点仅支持示例中的字段，未知字段拒绝）。
5. 预检（JSON 文件路径由真实环境决定）：`node scripts/teamctl.mjs plan --spec teams/example.paper.json --pipelines /path/to/pipelines.json`。只读输出规范化配置与摘要，无自动部署。出现不一致先在原面板修正；不要直接编辑权限文件。
6. 在 DSH 配置管理中将经过审核的原始 JSON Spec 对象加入 `teamPilotSpecs` 数组。保持本地 paper 模式，重启插件。数据库位于 `<stateFile>.teams.sqlite`，提案键目录位于 `<stateFile>.proposal-keys`。
7. 在管理面板的团队区域创建/确认已启用 crew，检查试点为 paused。核对配置摘要、试点限额、标的与到期时间，再人工激活。不得借 Agent 工具创建受管 crew。
8. 在正常交易时段，使用有效市场时间戳的行情、有效证据与合法票据，在独立模拟环境人工触发原链路 `lb_propose → lb_review → lb_execute_ticket`；先验证暂停/超额/过期等拒绝，再验证小额本地撮合、账本、次数与额度一致。若行情只有抓取时间，拒单属于预期。尚未在实际 DSH 完成这一步。
9. 查询：`node scripts/teamctl.mjs status --db /path/to/state.json.teams.sqlite`。暂停后确认新的受管订单被拒绝；重启再核对状态、未决意图和审计。配置改动应使用递增 generation 并重新人工审批。
10. 完成真实宿主试验及完整回归前，不恢复自动调度，不接券商实盘。回滚前先停止调度/执行、暂停试点并确认未决意图；备份新旧文件，不删除任何未决账本，确认无在途请求后按原插件部署方式恢复旧版本。旧版本不会识别试点限制，因此回滚不等于保留新门禁。

## 5. 实际测试记录
- 新增 unit：`node test/unit/team-pilot.mjs`，9 项通过。
- 新增实际注册/HTTP 黑盒：`node test/blackbox/team-pilot.mjs`，3 项通过（权限、激活、暂停、学习限制；未覆盖完整成功成交链）。
- 工具黑盒：`node test/blackbox/tools.mjs`，11 项通过。
- 暴露面：`node test/exposure.mjs`，6 项通过。
- 此次开发期间运行 `npm run check`：UI、文档、25 个工具快照、架构及语法检查通过；171 个单元测试文件通过，1 个 Windows SDK 相关测试文件的 2 个检查失败（Linux 无法加载原生 Windows SDK）。原基线还有工具快照路径兼容问题，已修复。`npm run check` 整体非零退出，不能算全绿。
- 最后一轮严格 Spec/提案键/行情时效修改后重新运行新增 unit、试点黑盒与工具黑盒，分别 9、3、11 项通过；没有重新运行整个旧套件。未执行完整 `npm test`、真实 DSH 定时任务、真实 SDK 或券商交易测试。

## 6. 下一开发门禁
先在真实 DSH Windows 环境复现全部原测试，完成本地模拟成功成交及故障注入；随后验证 DSH 可认证身份/调度查询和恢复接口、SDK 订单查询与幂等能力。完成这些后再实现自动部署、调度恢复、角色权限、全局组合风险与 L4 实验。未决订单未知时保持阻断，不以降低风控换取自动化。
