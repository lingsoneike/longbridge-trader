# Tasks

仅限副本 `longbridge-flash/longbridge-trader`。已授权、显式指定的 DeepSeek 4.1 Flash 负责 1–3 组，共 10 项；完成后停在 **10/12**，不得代勾 4.1、4.2 或以主代理署名。每步按 [规范](specs/paper-cycle-fee-review/spec.md) 与 [设计](design.md) F1–F5 在 `docs/investment-acceptance.md` 追加执行身份、编号、命令、预期、实测、失败与未验证边界，再勾选。只用合成输入；无真实账户操作、调度、授权、安装或推送。

## 1. B02 先复现再修复（未通过不进入 C01）

- [x] 1.1 记录 `git status -sb` 和 `node scripts/verify-investment.mjs --check run-2026-12-15T04-00-22-829Z.md`，应匹配 15 目标 68 命令。复跑 `node test/unit/reconcile-paper-week.mjs` 原 14 项；如有漂移先查明，不回滚别人修改。
- [x] 1.2 在上述测试加入 F1/F2 单侧故障，保持订单身份及原 reasons 不变。确认旧实现下错误计数、缺行、费用 null 和重复行均错误判 matched，日报计划买数冲突未被识别。记录失败断言及费用 1→99 正对照，不以导入失败或缺方法算复现。
- [x] 1.3 按 D1 独立核实窗口展示计数并复测 F1，断言日期、币种、计划代号、字段与两侧数字；同时篡改 fills 和 buys 仍识别。保留 51 单、损益归属、跨日去重及 null 计划用例。同步 B02 计数口径至 `docs/investment-goals.md`。
- [x] 1.4 完成 F2 缺行、重复、非法计数及未知金额的优先级。运行 `node test/unit/reconcile-paper-week.mjs`、`node test/unit/paper-period-report.mjs`、`node test/unit/check-paper-watch.mjs`。验证四种状态、正常 CLI 字段和脱敏不变，补充 B02 原因说明。

## 2. C01 费用对照与成本解释

- [x] 2.1 在 `test/unit/paper-cycle-fees.mjs` 先用 F3 手算值分别核对原日周报告与原评价。运行 `node test/unit/paper-cycle-fees.mjs`，断言上周费用分别 7 和 5，结束回合毛 10 净 5，本周净 −1，全期费 10。记录两种口径为何不能直接比较。
- [x] 2.2 实现 D2 纯只读入口与 F5 拒绝路径。同一测试核实正常→异常→恢复，文件对象不读盘、初始资金不猜、单币失败不伪装为全局成功、异常币种无已核实金额。文档写明拒绝原因和空周规则。
- [x] 2.3 按 D3 独立采集两个周界未结束费用、周内成交和结束回合费用。复跑 F3，断言 2+7=5+4，周后成交不回写带出；单侧 ±1、差值 0.0000009 与 0.000001 分别验证拒绝和容差。文档注明不以剩余项倒推。
- [x] 2.4 完成 F4 和中文摘要，复跑新测试及 `node test/unit/paper-evaluation.mjs`。断言同周两轮毛14费10净4转亏1，打平不计；覆盖多标的同毫秒、周界 ±1ms、空值和零、独立币种、输入冻结与敏感哨兵。补充 C01 用户可读示例和不代表收益率的限制。

## 3. 副本集成与交接

- [x] 3.1 `scripts/verify-investment.mjs` 的 C01 加入 `unit/paper-cycle-fees`，保留全部旧命令。执行 `node scripts/verify-investment.mjs` 确认 69/69、15 个目标、原评价与观察工具兼容；记录实际摘要，不覆盖旧凭证。
- [x] 3.2 核对 `git diff --check`、`git status -sb --untracked-files=all`、`openspec validate --changes --strict`，列明增量与测试限制。确认无部署、无真实数据、无旧任务重勾。第 3 组完成即停，交主代理独立验收。

## 4. 仅主代理独立验收

- [x] 4.1 分别用独立进程内存单点变异跳过展示计数、缺行、重复键、未知金额检查，另用读时未结束费用替代带出、取消费用平衡核对、把周末边界改为包含、把打平算转亏。每处确认命中一次且对应 F1–F5 用例变红；记录前后摘要、无落盘残留。系统 Node 与桌面 Node 各复跑日周核对、费用复盘、原评价、分日报表、分批成交和模拟观察黑盒，逐项记录退出码与通过数。
- [x] 4.2 主代理独立执行 `node scripts/verify-investment.mjs --record` 与 `--check <本次凭证名>`，核对 69 条、15 目标与摘要；审阅最终差异及未跟踪文件，严格校验全部 OpenSpec 和空白错误。记录与本轮基线的差异，保持真实多周数据、券商对账和实盘效果未验证；不自动归档、提交、推送或合并。
