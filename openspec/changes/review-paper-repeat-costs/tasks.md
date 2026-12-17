# Tasks

只在 `longbridge-flash/longbridge-trader` 工作。须先完成 `bound-paper-watch-json` 和 `verify-paper-team-attribution`，并收到新的实施请求。获授权且显式指定的 DeepSeek 4.1 Flash 负责第 1–3 组，停在 **8/10**；主代理负责第 4 组。每项按 [规范](specs/paper-repeat-costs/spec.md) 和 [设计矩阵](design.md)，先在 `docs/investment-acceptance.md` 记录身份依据、环境与摘要、命令、预期、实测、失败与未验范围，再勾选。仅合成夹具，不接账户、不改权限或启动调度，不提交、推送、合并、部署或归档。

## 1. 复现与分组

- [x] 1.1 执行 `openspec list --json` 确认前置分别 10/10、12/12；`git status -sb` 与 `node scripts/verify-investment.mjs --check <C02最终凭证名>` 核对副本及 71/71、15 目标。不满足即停，不以 B01 凭证替代。
- [x] 1.2 在 `test/unit/paper-evaluation.mjs` 按 R1 构造费用互换双账本。运行该脚本，先确认原两份评价一致，再断言应能区分 −1 和 +3，记录旧版因缺少该统计失败。保留原 intraday、未结束费用与脱敏断言。
- [x] 1.3 同一测试加入 R2、R3：对照手算做多、做空、分次增减、持续持有其他标的、重复后再开仓、交错标的、北京时间午夜和同毫秒边界。运行 `node test/unit/paper-evaluation.mjs`，确认旧计数符合预期，新增金额断言失败而非夹具回放异常。

## 2. 金额与说明

- [x] 2.1 按 D1、D2 在 `lib/paper-evaluation.js` 复用单次回放，按币种行添加 `repeatCosts`。复跑评价单测，核实 R1、R2、R3 的逐轮反转、金额、无重复时字段缺席及其他原值不变。更新 `docs/investment-goals.md` C01 的字段和口径。
- [x] 2.2 补 R4 的单侧异常、冻结、恢复、零费用与真实打平，复跑评价、`node test/unit/paper-cycle-fees.mjs` 及 `node test/unit/paper-team-attribution.mjs`，确保不挑选好记录、不改其他币种、周费用或团队归因。
- [x] 2.3 在评价单测先断言中文金额与非判定提示，再按 D2 修改评价文字并运行同一脚本。核实两本提示不同、无重复不增加文字、无身份泄露；在目标说明同步 R1 算例及不相加的原因。

## 3. 注册工具与回归

- [x] 3.1 在 `test/blackbox/simulator-observe.mjs` 加 R5，执行 `node test/blackbox/simulator-observe.mjs`，验证多币种 JSON 可直接解析、文本、反向重读、漂移和恢复、拒绝路径、无外部调用及存储不变。复跑 `node test/blackbox/paper-trial.mjs`，旧确认仍拒绝。
- [x] 3.2 `node scripts/verify-investment.mjs` 不带 --record，保留 71/71 命令和 15 目标；运行 `openspec validate --changes --strict`、`git diff --check` 和 `git status -sb --untracked-files=all`，核对增量与说明后停在 8/10。

## 4. 仅主代理独立验收

- [x] 4.1 逐进程内存变异：误含首轮、误用账户费用、只计卖出费、净额再扣一次、按汇总判断反转、跨日不清计数、组内提前平仓。逐个核对对应行为断言失败与源码前后摘要；系统与桌面 Node 各复跑第 2、3 组涉及的五份专项测试，记录退出码和通过数。
- [x] 4.2 独立执行 `node scripts/verify-investment.mjs --record` 和 `node scripts/verify-investment.mjs --check <新凭证名>`，核对 71 条命令、15 目标与摘要。复查所有增量、严格校验和空白，说明不证明盈利、过度交易、模型有效或交易授权。
