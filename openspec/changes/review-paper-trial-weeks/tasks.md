# Tasks

第 1–3 组只由指定 DeepSeek V4.1 Flash 在独立副本实施，第 4 组只由主代理复验。每项验证后再勾选，失败保留记录。只用临时夹具，不读取私人文件，不连接真实服务，不变更交易权限、运行模式、调度或部署。Flash 不提交或推送。

## 1. 固定 D01 证据口径与反例（Flash）

- [x] 1.1 在 `docs/investment-goals.md` 补充 D01 决策周与 D02 确认边界，核对总对照、最近 500、八周、空周、回滚和非收益口径与规格一致，保留原 15 个目标编号。
- [x] 1.2 在 `test/unit/paper-trial.mjs` 加入 F1 三本合成账及 3:1 不等权、两日两标的、误差持平用例。运行 `node test/unit/paper-trial.mjs`，验证旧总对照成立而周差异断言在旧实现未通过，在 `docs/investment-acceptance.md` 记下失败断言和独立算例。

## 2. 生成同批决策周对照（Flash）

- [x] 2.1 在 `test/unit/paper-trial.mjs` 加 F2/F3 固定时钟、临界毫秒、决策与成交跨周、倒序、空周、周相位及 501 轮用例。运行该脚本确认基线缺少周字段，不是夹具回放失败，记录预期周一日期与计数。
- [x] 2.2 在 `lib/paper-trial.js` 只从现有后续样本生成 `followUpWeeks`，按决策周比较两版误差；复跑 F1–F3，核对具体误差、非空周、`prior + Σ周 n`、原总对照与候选结果，空周不填零误差。
- [x] 2.3 在同一单测补齐 F4 第 0 代、无新结果、排除项、试用后回滚和重启、不可核实记录；运行 `node test/unit/paper-trial.mjs` 全绿，记录回滚后方向和先前 D02 确认回归到 `docs/investment-acceptance.md`。

## 3. Agent 解释与只读边界（Flash）

- [x] 3.1 在 `test/blackbox/paper-trial.mjs` 实现 F5 隔离链路，运行 `node test/blackbox/paper-trial.mjs` 确认工具 JSON、面板读与预览周字段一致，新增的中文变差周说明在旧文本上失败。记录前置状态和断言。
- [x] 3.2 在 `lib/tools/observe.js` 补充按周中文解读与局限。复跑 F5 验证方向、空缺、仅更早、本周与变更周、八个非空周、24000 字节预算、脱敏、跨周一致读、到期、只可成功一次、权限拒绝和无额外写入；核对 `docs/investment-goals.md` 用户示例。
- [x] 3.3 执行 `node test/unit/paper-trial.mjs`、`node test/blackbox/paper-trial.mjs`、`node test/unit/learning.mjs`、`node test/unit/observe.mjs`、`node test/unit/paper-evaluation.mjs` 和 `openspec validate review-paper-trial-weeks --strict`。在 `docs/investment-acceptance.md` 记录 F1–F5、失败与修复经过、实际结果和未验证范围；检查只修改上述六个文件及本清单，移交主代理。

## 4. 独立复验（仅主代理）

- [x] 4.1 独立按设计执行 P1–P7 进程内单点探针并核实还原，复算 A/B/C 及不等权结果；系统 Node 与桌面内置 Node 分别复跑 3.3 的五套用例。验收记录列出断言、版本、两端结果、源码摘要和脱敏边界；任一未检出退回 Flash。
- [x] 4.2 复核最终差异及权限边界，运行 `node scripts/verify-investment.mjs --record` 和 `--check <回执文件名>`、`openspec validate --changes --strict`、`git diff --check`，保留真实通过与失败记录。确认回执匹配、无私人数据或未解释失败，记录证据后再勾选；全套回归不等于长期学习有效。
