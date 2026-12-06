# Longbridge Trader v2 Runtime Preview（第二阶段增量改造）

## 1. 发布范围与限制

以 v2 Pilot ZIP 为基线，继续实现 C01/C04/C05、D01/D02/D03/D05/D06 的部分本地能力。保留原交易内核、25 个 Agent 工具、原生 Windows SDK 与默认空配置。此版本仍只允许受管团队在插件本地 paper 撮合，不允许 broker-paper/live 受管执行。不是完整生产 v2。Windows DSH 加载及人工空轮已验证；新增操作员入口的本地撮合仍以隔离回归为证，不代表真实宿主成交。未改变原来的非受管管线限制，也没有实现 DSH 自动调度、可信 Agent 角色身份、跨团队组合风险或 L4 策略发布。不得将操作员面板鉴权等同于真实角色 RBAC。

本版本的实现决策：新增轮次协议作为显式 opt-in（`spec.runtime.requireCycle: true`），以免改变上一版 Pilot 的已审核配置摘要。未开启轮次协议的旧试点仍按之前的时隙限额执行，但不具备本版本的票据轮次绑定保护。首次启用须增加 generation，走配置审批并人工重新激活。

## 2. 本次新增能力与源码

| 模块 | 文件 | 功能 |
|---|---|---|
| 逻辑时隙、轮次状态 | lib/team/cycles.js | 交易时段内时隙，SQLite 唯一约束，running/done/failed，单团队单运行轮次，单调递增 fence，租约不能越过时隙或到期时间 |
| 存储升级 | lib/team/store.js | 新增 team_cycles、cycle_tickets；保留旧配置和未决意图；配额与票据绑定共同检查；只读旧 DB 兼容 |
| 部署状态核对 | lib/team/deployment.js | 检查管线、配置摘要、模式、crew、挂单、未决意图、到期；输出 blocker；DSH schedule 始终标为 unverified |
| ContextPack | lib/team/deployment.js | 配置版本、轮次、fence、白名单、本队本地持仓、风险限制、已用与剩余额度。显式不含凭证；市场快照为 null，不冒充实时数据 |
| 运行时服务 | lib/team/pilot.js | 轮次动作、提案绑定、执行拒绝、Supervisor、重启中断保护 |
| 插件入口 | index.js | 提案入口获取当前 fence、出票后绑定、执行前两次检查、最终 reserve 事务检查；接入已认证面板、15 秒确定性 Supervisor |
| 管理界面 | ui/pages/CrewsManage.js、TradePage.js、client.js | 本地部署状态与 blocker、开启/续租/结束轮次、结构化上下文 |
| 控制面 | scripts/teamctl.mjs | plan/status、只读 reconcile/doctor、未执行 handoff、cycle-report |
| 配置模板 | teams/example.cycle.paper.json | 开启显式轮次要求的示例；旧模板不变 |
| 测试 | test/unit/team-runtime.mjs、test/blackbox/team-runtime*.mjs | 事务、迁移、租约、拒绝跨轮次票据、实际插件 HTTP/工具与本地撮合 |

## 3. 运行协议

1. 操作员通过已认证管理面板，核对实际部署条件及配置摘要，激活本地试点。
2. 在有效交易时段点击「开启轮次」。数据库按 `pipeline:exchangeDate:slotMinute` 唯一约束建立记录，返回 fence、leaseUntil、endAt 和 ContextPack。
3. 在 `paperOnly` 的本地 `paper` 模式，操作员可从同源、已登录的 DSH 浏览器面板依次提案、审核、执行本轮市价单。浏览器只传摘要、fence 和业务字段；团队凭证留在宿主内，不进入模型参数或操作审计。无需开放 Agent 交易工具。桌面端转发不保留 `Origin` 时，仍要求宿主确认已登录浏览器 peer，并校验防跨站请求头（普通跨站表单无法附加，API 不开放跨源预检）；此头不是登录凭证。有 `Origin` 的请求仍须同源。提案开始捕获当前 fence；出票后原子绑定票据（pipeline + ticketId + createdAt）到该 fence。如果异步期间租约失效，出票失败/遗留票据不可执行；不自动重试占用的提案键。
4. 执行入口先验证当前轮次和票据绑定，提交前再次验证；等待行情期间若浏览器准入失效，返回 `403 / BROWSER_OPERATOR_REQUIRED`，不消耗票据。SQLite reserve 在同一事务中再次检查配置、活跃轮次、票据绑定与额度。保护性减仓保留原 Pilot 的内部受控路径，不要求普通轮次票据；其完整覆盖仍需测试。
   成交前按 CLI → SDK → 公开行情查找首个带新鲜交易所时间戳的报价；抓取时间不算交易所时间，公开行情也必须过同样时效门禁。三者均不合格时返回 `TEAM_QUOTE`，不消耗票据额度，票据仍可在同一有效轮次内重试。
5. 操作员可以在当前租约有效时续租，携带当前 fence。过期、旧 fence、时隙切换均拒绝。租约期限最多到本时隙/交易窗口/试点到期的较早者。现有市场日历基础含周末、配置节假日和内置提前收盘，不保证完整交易所日历。
6. 点击「结束轮次」记录 done；无意图标为 no-intent，有意图标为 intents-recorded（不等于成交或收益）。存在未决意图时不能正常结束或开始轮次。
7. Supervisor 在插件启动及每 15 秒检查 active 团队。遇到配置/管线/权限/模式/挂单/未决意图异常或租约过期，暂停并记录原因；不自行恢复。执行门禁不依赖等待下一次 Supervisor。
8. 插件重启时不复用旧运行租约：运行轮次 failed、团队 paused。该时隙不可重复开启。等待下一个时隙，确认未决意图及配置后人工激活。

故障语义：SQLite 不可用时受管门禁失败关闭；未决意图不得通过删库、清理或重新配置解除。现有独立保护路径及旧管线不等于整个账户的独立 Kill Switch。当前假设同一 paper 账本只由一个插件进程所有；多个 SQLite 连接的轮次竞争已测，但跨进程纸面账本协调未实现，禁止部署多个插件写同一账本。

## 4. 安装和迁移

新团队无需另建页面：「团队管理 → 进入工作区」会定位到该团队的管线；三种账户模式共用此入口，但账户数据按模式隔离。锁定的插件模拟盘（`paperOnly`）内、尚未配置试点的启用团队会获得预填草稿。先按提示处理白名单、额度或相同标的重叠，再预览并确认保存：后台重新核对最新的管线和团队条件、确认摘要，将配置原子保存到同一个团队 SQLite 数据库，初始状态为 paused。未点击保存不会创建试点；已有试点不会被草稿覆盖，包括下面的宿主静态配置。保存后另行人工激活、手工开轮；工作区试点重启后需要重新激活。当前草稿是首次登记流程，不用于换届或续期。不会创建调度、切换账户或发送订单。

以下手工 JSON 流程适用于静态配置、迁移和审核。不要同时通过宿主配置和工作区登记同一管线。

1. 停止原插件和调度，备份原 Pilot 目录、DSH 配置、pipeline/crew/paper/state/审计、提案键和 `<stateFile>.teams.sqlite`；SQLite 使用 WAL，停止进程后完整备份数据库及存在的 `-wal`/`-shm` 文件。确认没有未决订单再升级。
2. 在隔离的本地 paper 环境替换插件；保留原有 Windows SDK。确认 DSH 所用 Node 支持 `node:sqlite`。本次运行 Node 22.16.0 Linux。
3. 保留原有 `teamPilotSpecs` 不会自动开启轮次协议。选择单个试点并从 `teams/example.cycle.paper.json` 复制配置。保持原已批准的风险参数；如从 Pilot 迁移，必须使用大于现有值的 generation。实际标的、价格、整手数量、资金和限额需要匹配，示例不保证能产生有效订单。
4. 在真实管线文件上预检，输出摘要，不直接修改权限文件：

```bash
node scripts/teamctl.mjs plan --spec teams/example.cycle.paper.json --pipelines /path/to/pipelines.json
```

5. 将批准后的 JSON Spec 加入 DSH 的 `teamPilotSpecs`，重启插件，SQLite 自动添加表；新摘要默认 paused。在团队面板确认 blockers 为空，再人工激活。
6. 在有效交易时段开启轮次。`paperOnly` 开启时在本轮卡片中使用「人工票据 · 仅本地模拟盘」，无需读取团队提示词或切换券商模拟盘。提案之后分别核对并确认审核与执行。遭遇 `TEAM_QUOTE` 时不要降低时效阈值或补造时间戳。不得让模型冒充操作员通过 HTTP 或操作文件代替审批。
7. 在租约内续租（如需要）或结束轮次。仅 `paperOnly` 模式下，若本时隙的最新租约到期、没有任何执行意图或相关订单、且试点未被人工暂停，登录操作员可在当前时隙结束前选择「恢复本时隙」。恢复使用同一时隙、分配新 fence，使旧票据失效，不重置每轮或每日额度。已有执行、账本异常、手动结轮或人工暂停不会开放恢复。暂停、重启及下一时隙应检查旧票据不能执行。上下文是生成时快照，不能替代执行门禁或最新行情。
8. 运行以下只读命令核对运行时：

```bash
node scripts/teamctl.mjs status --db /path/to/state.json.teams.sqlite
node scripts/teamctl.mjs doctor --db /path/to/state.json.teams.sqlite
node scripts/teamctl.mjs reconcile --spec teams/example.cycle.paper.json --db /path/to/state.json.teams.sqlite
node scripts/teamctl.mjs cycle-report --pipeline PL000010 --db /path/to/state.json.teams.sqlite
node scripts/teamctl.mjs handoff --spec teams/example.cycle.paper.json --pipelines /path/to/pipelines.json
```

`reconcile` 是离线配置摘要核对，发现 drift 或未决意图退出码 2；并不自动 apply/rollback，也无法证明宿主状态。`doctor` 是离线诊断。`handoff` 输出稳定交接键和所需审批，状态 blocked/executed:false，不是已经实现的 DSH 接口。`cycle-report` 展示最近 50 个轮次及票据/执行意图关联，可作为未来 Episode 采集基础，不推断收益和结算。面板的 deployment 检查是插件实际状态检查，仍不能证明调度资源存在。
9. 回滚前停止执行、暂停并对账，完整备份新账本。旧 Pilot 不会识别轮次限制，禁止直接恢复旧自动调度。配置回滚必须是新的人工审批 generation，而不是降版本绕过。

## 券商模拟盘人工入口（独立于团队试点）

- 保留 `paperOnly: true` 锁定实盘；`allowBrokerPaperOrders: true` 仅开放长桥券商模拟盘的人工入口，Agent 工具可继续配置为 `read-only`。没有模拟盘专用 OpenAPI 凭证（`lb_papertrading`）时不能切换；实盘 token 与 CLI 登录均不替代。重启默认回到插件本地模拟盘。
- 登录面板、切到「长桥模拟盘」，在「工作区」使用符合条件的独立启用管线；本地试点及其保留标的不可复用。限价提案、审核、提交是三个单独确认，模拟订单不能由 Agent 或定时任务提交。
- 面板仅撤销当前运行、当前模拟账户中此入口提交的委托。切换模式、轮换凭证或重启后，不要在面板重试撤单；请到长桥模拟账户核对。任何提交或撤单结果不明时，先查券商订单，不要重复发送。

## 工作区 · 只读团队协作（未启用执行）

- 工作区按管线展示 Lead、研究员、交易员（只拟提案）、风控员和巡检员的计划职责。实际 Agent ID、状态、输出和交接仅可来自本管线的真实宿主轮次；未启动时不创建假会话或假输出。
- 插件已实现单管线单轮、角色实例去重、管线/模式/版本变化时中止和限时、经裁剪的本管线数据以及人工启动鉴权。插件重启清除内存中的只读运行记录；没有新增定时任务、订单工具或券商权限。
- 当前 DSH 0.2.2-rc.5 的 `agents.create` 创建持久化会话，`origin: 'subagent'` 不能禁止普通 Web 分叉。原会话的工具限制不会随历史继承。因此适配器默认关闭，工作区可查看计划职责，但不能运行。启用前宿主必须提供经过验证的临时隔离 Agent，或对持久隔离会话强制禁止普通分叉、恢复以及调度接管；不能用可改的提示词声明代替。

- 「会话演示记录」从 `<stateFile>.collaboration-reports.json` 只读加载，按管线和团队 ID 精确匹配。手动导入的交接摘要与正式轮次分开；会话 Agent 名称不是宿主轮次 Agent ID，不会改变协作启动资格、审计或交易状态。

## 券商模拟盘 · 单交易员委托原型（离线，未部署）

- `lib/team/broker-paper-trader.js` 不创建 DSH 会话或注册工具。可信后端生成本轮身份，一次模型调用只接收白名单报价与授权方向；模型输出只能是放弃或一个结构化限价意图。模型看不到授权句柄、管线绑定或券商凭证，也不能指定账户、请求编号或路由。
- 后端在调用模型前和发送意图前核对范围、停用状态及报价时间；`lib/team/broker-paper-delegation.js` 另外独立限制账户、方向、金额、笔数和有效期，并先落盘再送出。晚到的模型结果不会越过撤销门禁；已经送出的委托不能用撤销授权来撤单。结果未知时暂停新授权，直到核对同一账户和请求的券商证据。
- 在真实 DSH 上已验证模型流加假券商，不创建 Agent 会话，不提供工具，不配置后台任务。这不等同于接通券商。
- `lib/team/broker-paper-transport.js` 复用执行保护并要求新鲜的签名风控结果和同一模拟账户的对账结果，拒绝任何未决意图（含普通对账宽限期内的意图）；等待检查结束后再次验权。提交结果不明时只接受原始券商回报中的唯一匹配记录，账户、关联标记和订单字段缺一不可。缺失、重复或缓存快照均不能解锁。收到「已接受」也不代表成交。
- 本地代码已补充「只读预检」，仅供登录操作员检查当前运行、当前模拟账户的港股限价票据。管线须已启用且团队有效，票据须已审核且签名有效；使用带交易所时间的行情、购买力或可卖持仓、新读的模拟账户订单和现有风控门禁。预检不写票据或对账台账，不授权、不提交，也不保证之后仍可提交。隔离假券商已验证，尚未部署此入口。
- 委托原型仍未接入生产提交路由。启用前须让真实适配器通过现有模式、账户、白名单、市场、行情、限额、签名审核及提交门禁；对账须使用原始模拟账户回报，不得直接信任面板显示或本地推断。操作员需要确认具体限额、方向、到期时间；不得从此原型绕过现有风控直接调用 SDK。

## 券商模拟盘 · 操作员逐项授权的 Agent 入口

- Windows DSH 已部署此入口。插件重载后默认处于本地模拟盘；由操作员切换到「长桥模拟盘」，在工作区选管线，再由 Agent 发起配对申请。核对 Agent ID 后先选择「仅授权查询」；配对不包含下单权限，也不需要传递凭证。
- 主动登记证据、创建待审核提案、申请停用管线或关闭团队分别需要独立授权。管理申请由操作员确认，Agent 不直接变更配置。管理成功后必须重新绑定。
- 提交、撤销和原生改价是三个独立动作，每笔都须由已登录操作员确认明确条款。失效或已用授权不得重放；回报不明不得重发。撤销绑定只阻止未发出的请求，不取消已发送的订单。
- 截至部署时已通过假券商正向和拒绝用例、真实宿主未配对拒绝检查；正向真实面板配对待验收。本次未提交真实模拟委托，未启用无人值守，实盘保持锁定。

## 券商模拟盘 · 管线直授权

- 工作区的「模拟盘直授权」是可撤销的操作权限，不是交易信号。绑定只对当前宿主 Agent、账户及管线生效；旧授权不自动升级。实盘保持锁定，不提供定时下单。
- 直授权允许审核并提交自己创建的模拟票据，允许停用绑定管线或关闭其团队，以及对本次运行登记的管线模拟委托撤单或非激进改价。提交仍须通过签名预检，并在发送前按实际限价与数量持久扣减管线额度；回报不明不重发。
- Windows 宿主已加载并验证拒绝路径；正向真实面板配对待验收。所有发送和回报丢失用例均使用假券商。
- 计划中的知识判断是独立前置门禁：由操作员发布的知识规则决定是否发起提案，行情和披露仅用于核实规则条件。缺数据或无适用规则时不交易。该门禁尚未接入；直授权不能视为知识策略已验证。

## 5. 下一阶段门禁

- DSH 源码/SDK 或正式接口文档：验证可信的调用者身份、schedule_create/query/update/delete、回执及重启语义。实现 DSH adapter、真实 Provisioner、持久部署操作日志、资源发现与补偿式回滚。不要假设这些 API 存在。
- 将 operator-started cycle 过渡到可信宿主调用，身份绑定 Lead/Researcher/Trader/Risk/Inspector，验证旧 Agent fencing、最小权限、凭证托管；保留 HUMAN_ONLY。当前 Windows DSH 0.2.2-rc.5 的调度投递 `source.kind: 'schedule'` 不含任务身份；投递回执在消息入队之后写入，不能作为 Agent 开始处理时必然可用的权限依据。浏览器所有者、API peer、共享 crew 凭证与 Agent 团队角色不可互相替代。未实现自动交接。
- 按真实 Windows 宿主运行完整回归、真实单团队本地模拟定时试点、恢复测试；自动调度必须等实际门禁通过。
- 完善账户级组合风险、跨团队原子预留、容量与隔离测试，再从 1→3→10 团队扩容。
- 基于真实订单与成交/结算事实扩展 Episode、时间切分 OOS、Shadow/Canary、规则审批。不得自动提高风险或开启实盘。

## 6. 回归记录

- `node test/unit/team-runtime.mjs`：8 项通过（含旧 DB 迁移、多个连接、跨时隙、租约、重启与 Supervisor）。
- `node test/blackbox/team-runtime.mjs`：3 项通过，经过真实插件注册的 HTTP 路由与 Agent 工具，模拟宿主鉴权。
- `node test/blackbox/team-runtime-fill.mjs`：2 项通过。使用测试内的假 SDK 行情与假凭证，实际执行提案、审核、本地 paper 撮合，查持仓和执行意图，无券商提交；下一时隙拒绝仍有效的旧票据。未连接真实券商。
- `node test/unit/team-pilot.mjs`：9 项通过；`node test/blackbox/team-pilot.mjs`：3 项通过；`node test/blackbox/tools.mjs`：11 项通过；`node test/exposure.mjs`：6 项通过；`node test/flow.mjs`：20 项通过。
- UI 构建、工具文档、25 个工具接口快照、架构检查及语法检查通过。全量检查结果见交付报告末尾。
- `npm run check`：前五项检查通过（UI、文档、工具快照、架构、392 个 JS/MJS 源文件语法）；单元测试 172 个文件通过、1 个文件失败。失败文件 `test/unit/sdk.mjs` 共 6/45 检查失败，日志显示缺少当前 Linux 平台的 native binding；没有在真实 Windows DSH 环境复跑，不能将整体 check 判为通过。该命令因此未继续执行最后的 exposure，但已单独运行且 6/6 通过。未执行完整 `npm test`。
