# Tasks

仅限副本 `longbridge-flash/longbridge-trader`，按 [设计矩阵](design.md) 和 [行为规范](specs/paper-week-activity/spec.md) 执行。已授权且显式指定的 DeepSeek 4.1 Flash 负责 1–3 组，完成即停在 **9/11**；第 4 组只由主代理独立完成。每项先向 `docs/investment-acceptance.md` 追加身份、编号、命令、预期、实测、失败及未验边界，再勾选。仅合成样例，不操作真实数据、券商、调度、安装或权限，不改原仓库，不归档、提交、合并或推送。

## 1. B02 日周证据（I5）

- [x] 1.1 执行 `git status -sb` 和 `node scripts/verify-investment.mjs --check run-2026-12-15T05-11-25-356Z.md`，应匹配 15 目标、69 条。运行 `node test/unit/reconcile-paper-week.mjs`、`node test/unit/paper-cycle-fees.mjs` 确认原 25/8 项通过；有漂移先核实，不回滚他人改动。
- [x] 1.2 在 `test/unit/reconcile-paper-week.mjs` 加 I5 日/周 × 币种行/计划行/身份 × 非法字符串/null/缺字段。仅添加坏行，保留原身份、原因与合法数据。运行该测试记录旧版 matched、回显或计划编号位移的实际错误断言；另测合法费用差异 1→99。
- [x] 1.3 在 `lib/paper-week-reconcile.js` 按 D1 统一校验，复跑上述测试，并在临时子进程从窗口来源复验至周结论及费用复盘。断言 type-unknown、脱敏、原有差异和合法编号，保留 51 单、跨日去重及 CLI 正常与拒绝路径。更新 `docs/investment-goals.md` 的 B02 说明。

## 2. C01 无单资金与上周活动（I1–I4）

- [x] 2.1 在 `test/unit/paper-cycle-fees.mjs` 增加 I1/I2，先运行 `node test/unit/paper-cycle-fees.mjs`，记录旧版 1000→999、缺 seed 和另一币 500→499 仍报空或全局已核实的失败，保留正常空账本作对照。
- [x] 2.2 在 `lib/paper-cycle-fees.js` 落实 D2，复跑 I1/I2。核实现金容差两侧、仅初始资金有键、未知键、键序互换和恢复；逐币核对失败行字段与中文原因。更新目标文档，区别无订单资金与历史有盈亏的闲置周。
- [x] 2.3 增加 I3/I4，复跑费用测试，记录仅前周或本周有交易时误判的旧版失败。用零费持仓、当周打平和历史盈利 5 作独立对照，不能以导入异常或不存在的方法作为失败证据。
- [x] 2.4 在同一模块落实 D3，复跑费用与 `node test/unit/paper-evaluation.mjs`。确认周界前 1ms/恰好/后 1ms、空周、未平仓 null、真实零、现金错 1、覆盖不足与恢复；保留 F3 的 2+7=5+4。同步目标文档和中文示例。

## 3. 兼容与交接（I6）

- [x] 3.1 用 I6 验证冻结输入、重复计算、文件 getter 不触发及异常恢复。运行 `node test/unit/paper-period-report.mjs`、`node test/unit/paper-fill-days.mjs`、`node test/blackbox/simulator-observe.mjs` 和两组修改后的测试，逐项记录结果，原工具和正常输出不变。
- [x] 3.2 运行 `node scripts/verify-investment.mjs`（不带 --record）应仍为 69/69、15 目标。执行 `openspec validate --changes --strict`、`git diff --check`、`git status -sb --untracked-files=all`，区分既有与本次差异，登记摘要，停在 9/11。

## 4. 仅主代理独立检查

- [x] 4.1 独立进程内存单点变异分别恢复旧空账本捷径、忽略无单第二币、按全期成交判活动、按金额判持仓、忽略非法身份、让非法计划参与编号。每个变异需命中目标断言，记录数目和源码前后哈希。用系统与桌面 Node 分别复跑周核对、费用、原评价、分日报表、分批成交与模拟观察，逐项记录通过数及退出码。
- [x] 4.2 独立执行 `node scripts/verify-investment.mjs --record` 和 `--check <新凭证名>`，核对 69 条命令、15 目标及摘要；审阅最终差异、未跟踪文件、空白和全部 OpenSpec 严格验证。写明未验证真实多周及外部对账，不将任务勾选当作上线批准。
