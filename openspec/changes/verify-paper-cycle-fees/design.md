# Design

## Context

2026-12-15 副本 `flash/isolate-paper-rebinding-requests`，HEAD `6abcd30` 加未提交变更。上次变更 `reconcile-paper-week-evidence` 已勾 12/12，既有 4.1、4.2 记录并非本轮独立验收。主代理本轮实测：

- 系统 Node 24.18.0 和桌面 Node 24.22.3 各运行 `node test/<名称>.mjs`：unit/check-paper-watch 28、unit/reconcile-paper-week 14、unit/paper-period-report 12、unit/paper-fill-days 9、unit/watch-history 20、blackbox/simulator-observe 14，均退出 0，各 97 项。系统另跑 unit/paper-evaluation 13/13。
- 五个独立 `registerHooks` 内存单点变异，各命中一次、测试退出 1。去掉末日日周分段对照 → R1 非最后切换差 1ms，1/28 红；移除日最长与周最长对照及日端校验 → R1 119→1，1/28 红；日 fills 直接相加 → R4 两日同单，1/14 红；跳过计划金额 → R3/R4，2/14 红；跳过身份 → R3、两项 R4、R5，4/14 红。三份源码 SHA 与 `docs/investment-acceptance.md` 4.1 一致，未写探针。
- `node scripts/verify-investment.mjs --record` 68/68、15 目标、SHA256 `9514eae1331def69d00b688da5d7bcf7febf14417861bc3e0f41aabb57a02ffb`。`--check run-2026-12-15T04-00-22-829Z.md` 匹配。创建本提案前 `openspec validate --changes --strict` 5/5、`git diff --check` 通过。仅合成证据，未验证真实连续周或券商。

**新增失败，非真实账本事故**：用下列 F1 样例，在内存包装 `paperWindowEvidence`，只变动周期长度恰为 604800000ms 的 report，身份和 reasons 不动。每次只改一项，从 `reconcilePaperWeek` 观察最终状态。原始 matched；费用 1→99 得 different 1 条；单数 1→99、删除计划行、费用 1→null、复制币种行分别仍得 matched，均 0 差异 0 理由。纯比较另见日报计划买数 1→0 仍无差异。`lib/paper-week-reconcile.js:60–84,121–155,173–198` 用 Map 覆盖重复键，以身份代替行存在性和报表计数，但输出原行；`test/unit/reconcile-paper-week.mjs:223–234` 同时移除了行和身份，未覆盖这条路径。

## Goals / Non-Goals

**Goals:** F1/F2 先堵住周核对假一致，再按 F3–F5 用同一模拟快照解释费用时间差，不从一个等式推算四个数。

**Non-Goals:** 不以成交周已实现损益等同空仓回合损益，不比较当前收益率、最大回撤或团队业绩。无新 CLI 或工具；不改变部署、权限、账本格式、初始资金或已有插件输出。无真实数据读取。

## Decisions

### D1 先校验报表，再对照身份，最后判定状态

保留 `collectPaperWeek` 七日与整周独立归期。抽出可直接测试的纯判定入口接收两侧原始证据，生产和测试共用；不要通过测试专用参数跳过收集或手写假结论。各窗口建索引前先检查分组唯一、金额有限、计数非负安全整数，币种只认 HKD/USD/CNH；每个身份要求币种行和提交计划行（含 null）。从完整身份独立得各范围计数，逐窗与报表三个字段核对；不能只校验买+卖=总数。纯归属行允许零计数。保留原有跨日并集、金额差 `<1e-6` 及身份对照，不改 50 条展示限制。

重复、缺行、计数非法、未知金额分别用固定原因 `duplicate-group`、`missing-group`、`invalid-count`、`amount-missing`，不输出异常键或任意文本。已确认的报表计数冲突追加 `{scope,currency,pipeline?,window,field,reported,verified}`，window 为北京时间日期或 `week`。资料不足优先，受污染字段不声称可确认。两侧原本都合法、但一侧整组及其身份同时缺失，沿用既有缺键差异；遗留跨日证据不足保留原有不可比明细与 incomplete，不升级为确定差异。正常 CLI 字段与 SHA 不变。

### D2 只读入口及外部契约

新增 `lib/paper-cycle-fees.js` 的 `reviewPaperCycleFees(paper,{now})` 与中文摘要。仅接受显式无文件的 `{state,initialCash}` 本地模拟快照和固定毫秒读时；拒绝含 file、恢复或加载异常的对象，不构造 PaperLedger，不猜资金、不访问磁盘。先核 `lib/paper.js:62–70` 形状，再复用 `lib/paper-evaluation.js:245–278` 和修正后的日周核对。不能只信 available 总标记。全局账本不完整或差异则停止给数字；评价仅单币不可用时逐币拒绝。无活动且完整为空；即使周内无成交也要查以前仍在途的回合。

白名单 `{start,until,asOf,status,byCurrency,summary}`，有效时间按既有周核对格式，非法时为空。全局状态 `verified | empty | incomplete | different`，不足优先于差异，逐币标明状态及固定原因。已核实币种仅列 `currency,status,openingFees,tradedFees,closingFees,closed,closedFees,beforeFees,netPnl,feeReversals`；失败币种仅 `currency,status,reason`。中文明确成交费用与回合费用的差别，不显示原始行、提示内容或标识。无结束时 closed=0、closedFees/beforeFees/netPnl/feeReversals=null；等式仅对明确无结束的空集合采用加总恒等元 0。无周内成交且覆盖完整时成交费用可为 0。空周且无在途或结束回合不推断零收益。

### D3 费用核对路径

读时与 `weekBounds` 共用，按币种复用 `lib/paper-evaluation.js:85–175` 已核实的回放规则。可抽出共用内部回放观察点，但不改既有导出结果或额外发起 I/O。按每个相同毫秒的全部成交完成后判断所有标的仓位，取严格早于两个周界的在途累计费用，跨界后才清零的不回写旧周。上周结束回合独立累计扣费前现金流、费用、扣费后及转亏数（扣费前 >1e-8 且净值 <−1e-8）；与原评价 `review.weeks` 按 monday 对齐核对笔数、金额和跨周数。成交周费用取 B02 实际成交统计；复核 `openingFees + tradedFees = closedFees + closingFees`，不得用差额补任一项或拿读时 unfinishedCycleFees 替代历史值。非有限值判不足，有限金额绝对差 ≥1e-6 判差异，闭合前不舍入。不要从周已实现列再扣费。

### D4 可重复的行为矩阵（均为合成样例）

默认 now=2026-12-15T10:00:00+08:00，上周为 12-07 至 12-14 左闭右开。用 `test/unit/paper-evaluation.mjs:9–22` 的 v3 内存结构，创建于 11-01，HKD 初始 1000，每次一股，完整成交，生成不同 P 编号。预期由手算确定。入口→动作→输出，均做正常→单点异常→恢复重跑并深比较输入不变。

|编号|正常、边界及异常|预期|
|---|---|---|
|F1|12-07 11:00 买 100 费 1，计划 X。分别改周 fills、当日计划 buys、同时改周 fills 与 buys 为 99；再测负数和小数|正常 matched；前三种 different 并精确定位；非法值 incomplete。保留跨日同单、只归属行、51 单|
|F2|按 Context 四例逐项只改 report；另测计划重复、同日缺行、仅周费改 99、重复与差异并存|不可再假一致；分别检查状态、原因、未知非零填、优先级和原合法 CLI 输出|
|F3|12-04、08、11、14 北京 10:00 买100费2、卖110费3、买90费4、卖94费1；卖出已实现 5、−1，末现金1004。仅改一侧费用 ±1，再测金额边界|原两个报告已实测上周成交费7、结束费5、扣费前10、净5，本周结束费5净−1，全期费10；新复盘应另给带入2带出4。篡改报差异，不能给核实损益|
|F4|将首买移至12-07，末卖移至12-11稍后；末卖改为打平。另测同毫秒换标的、周界−1/0/+1ms、整周持仓无成交、独立 USD 零费用|两轮毛14费10净4转亏1，打平不算；同刻不拆轮，边界归期正确；区分空值与零|
|F5|现金错1、持仓错、缺 seed、周中启动、分批、影子、含 file、无效时间、空账本；双币一方失败；含敏感哨兵、冻结输入，重复及恢复|分别核实原因和受影响范围，无泄漏、无读写、无旧结果；不改变已有报表、工具与权限|

## Risks / Trade-offs

- 共用同一账本不能证明外部真实成交 → 展示为内部复核，不能宣称券商对账或收益能力。
- 上周跨日挂单能分日核算却不满足整账回放 → 保留 B02 结论，C01 仍标资料不足，不放松回放门槛。
- 附带过多历史数据和标识 → 只保留边界累计量和分币种汇总；不截取最近 50 单推算。若改动触及已部署入口，停止扩大范围，交主代理复核。
