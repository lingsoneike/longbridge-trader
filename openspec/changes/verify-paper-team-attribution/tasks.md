# Tasks

仅在副本 `longbridge-flash/longbridge-trader` 实施。已授权并显式指定的 DeepSeek 4.1 Flash 负责第 1–3 组，完成后停在 **10/12**。第 4 组只由主代理独立执行。每项对照 [设计矩阵](design.md) 与 [行为规范](specs/paper-team-attribution/spec.md)，先在 `docs/investment-acceptance.md` 追加执行身份及可核实依据、编号、版本、命令、预期、实测、失败与未验范围，再勾选。仅合成数据和隔离测试，不读真实账户、不改原仓库、权限、调度和学习，不提交、推送、部署或归档。

## 1. 前置：修正空周展示 G0

- [x] 1.1 执行 `git status -sb`、`node scripts/verify-investment.mjs --check run-2026-12-15T06-25-23-322Z.md`，核对 15 目标 69 命令；运行 `node test/unit/paper-cycle-fees.mjs`（14 项）、`node test/unit/paper-evaluation.mjs`（13 项）。如有漂移先核实，不还原他人改动。
- [x] 1.2 在 `test/unit/paper-cycle-fees.mjs` 加 G0：四种零成交订单单独和与另一健康活动币并存、整份初始资金缺失与缺键、错账、混账和恢复。运行该测试，确认旧版多余 empty 行、缺 initial-cash 行分别触发真实断言失败。
- [x] 1.3 按 D0 仅修 `lib/paper-cycle-fees.js`，更新 `docs/investment-goals.md` 的 C01 示例。复跑费用测试和 `node test/unit/reconcile-paper-week.mjs`，核对空数组、拒绝原因、金额缺席和已有 I1–I6；未通过不进入第 2 组。

## 2. 团队贡献的证据与归属

- [x] 2.1 新建 `test/unit/paper-team-attribution.mjs`，按 D3 建 T1 与 T5 真实回合链。运行 `node test/unit/paper-team-attribution.mjs`，确认净 5、断绑定只拒绝团队、两团队交叠时账户净 1、周界前 1ms 和恰好零点的手算结果。
- [x] 2.2 在同一测试加入 T2/T3，分别变更标的、策略版本、策略摘要、声明存在性，覆盖部分缺项、好坏混合、合格历史、无策略及保护退出。先运行并记录旧版错误 VERIFIED，必须能证明错标的和错误策略分别被测试发现。
- [x] 2.3 按 D1 修改 `lib/paper-evaluation.js`，补 `test/unit/paper-evaluation.mjs` 合成样例的真实合法标的，不移除原断言。运行两份评价测试与 `node test/unit/team-learning.mjs`，复核账户独立、团队整行拒绝、恢复及无策略兼容；在目标文档 C02 补充可归属条件和跨周示例。

## 3. 故障提醒与集成

- [x] 3.1 在归因测试中加 T4：一团队有未决、另一报告读取抛出哨兵，交换顺序、恢复、解除未决，另测 21 条停用未决、无未决、登记读取失败、重复编号和非法计数。复跑确认旧版具体丢失的编号和文字，区分登记失败与报告失败。
- [x] 3.2 按 D2 只在评价与中文说明中保留有依据的待核对提醒，补 C02 异常输出说明。复跑归因和原评价测试，核查登记仅读一次、未决团队不读业绩、20/21、无金额、无泄露、旧无未决返回不变。
- [x] 3.3 完成 T6 冻结输入与恢复断言，运行 `node test/unit/paper-team-attribution.mjs`、`node test/blackbox/team-paper-operator.mjs`、`node test/blackbox/simulator-observe.mjs`；记录结构与中文、磁盘漂移拒绝、历史和未平仓不算零、无新增外部动作。将新归因测试及既有 `unit/team-learning` 各一次加入 `scripts/verify-investment.mjs` 的 C02，保留旧命令。
- [x] 3.4 运行 `node scripts/verify-investment.mjs`（不带 --record），应为 71/71、15 目标；执行 `openspec validate --changes --strict`、`git diff --check`、`git status -sb --untracked-files=all`，记录摘要与增量范围，停在 10/12。

## 4. 仅主代理独立验收

- [x] 4.1 在独立进程内存分别恢复 G0 两个旧分支、跳过标的、跳过版本、跳过策略摘要、允许单边缺失、移除故障未决投影，共七次单点变异。每次确认目标断言失败，不计语法错误。核对源码前后 SHA256 一致，系统与桌面 Node 分别复跑 3.3 三套、原评价、团队学习、费用与周核对，记录通过数及退出码。
- [x] 4.2 独立运行 `node scripts/verify-investment.mjs --record` 及 `--check <新凭证名>`，核实 71 条命令、15 目标、源码摘要与新增映射。审查全量差异与未跟踪文件，复跑空白和 OpenSpec 严格验证。写明仅离线验证，不代表真实策略已加载、团队盈利、外部对账、授权或上线许可。
