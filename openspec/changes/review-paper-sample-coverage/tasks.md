# Tasks

仅在独立副本离线实施。复用非 GPT 代理：DeepSeek 4.1 Flash 负责 1–3 组代码和测试；主代理协调文档、勾选与第 4 组。每步核实实际结果后更新，复跑 `openspec instructions apply --change review-paper-sample-coverage --json`。不可改交易逻辑、权限、真实数据、调度或部署。

## 1. 固化现状与预期（先覆盖旧版缺口）

- [x] 1.1 在 `test/unit/paper-trial.mjs` 增 V1、V2：三组 15+15、0/1/28/29、空和不可核实、周界与跨年、迟到卖清和跨周重读。跑 `node test/unit/paper-trial.mjs`，核对基线旧字段，确认失败指向缺少新分布而非夹具错误。
- [x] 1.2 同一单测增 V3、V4：10 轮第 8 轮提前决策、时间切点 ±1ms 及等号、试用回滚、同刻跨 500 边界及排除项；手算各桶四项及汇总，复跑确认旧逻辑的样本总数与结论符合预期，新断言能检出缺口。
- [x] 1.3 在 `test/blackbox/paper-trial.mjs` 以隔离入口固化 V5、V6 公开报告、中文、授权与拒绝断言；跑 `node test/blackbox/paper-trial.mjs` 记录预期失败。将预分与验证区别、复现步骤和初始结果写入 `docs/investment-goals.md`、`docs/investment-acceptance.md`，核对无账户或临时数据入库。

## 2. 派生样本覆盖并保护原行为

- [x] 2.1 在 `lib/paper-trial.js` 使用现有留存、时钟、切分与重叠规则生成顶层 `sampleCoverage`。运行 V1–V4，核对行数、键集合、八周与 prior 守恒、已使用留出不重复扣除、原质量与对照不变。
- [x] 2.2 在受影响的旧周表比较处单独断言新字段，保留其余字段的完整比较。运行 `node test/unit/paper-trial.mjs`、`node test/unit/learning.mjs`、`node test/unit/paper-evaluation.mjs`，在验收记录写明新旧差异与边界，确认没有修改训练或交易代码。

## 3. Agent 说明与入口一致性

- [x] 3.1 在 `lib/tools/observe.js` 为已有 trial 说明追加简洁覆盖解释。跑 `node test/unit/observe.mjs` 和 V5 工具黑盒，验证本周空、全旧、全空、不可核实四种说明与 JSON 一致，不把预分称作新验证、不建议凑交易。
- [x] 3.2 运行 `node test/blackbox/paper-trial.mjs`，核实 V5、V6 两种操作在 119999/120000ms、周界、已观察/未观察漂移、读库失败与恢复、模式和操作者拒绝、额外入参下的公开投影、响应码、代次及存储变化；普通读不泄露票据，假券商零写入。
- [x] 3.3 复跑前述五套测试和 `openspec validate review-paper-sample-coverage --strict`，在验收记录列明命令、版本、结果与未验证边界；移交时核对仅涉及两份运行代码、两份测试、两份目标/验收文档及本清单。

## 4. 独立复验与最终裁定（主代理）

- [x] 4.1 复用 GLM 独立复算、Qwen 核权限；主代理在系统和桌面内置 Node、不同主机时区各跑五套测试并复算 V1–V6。按设计独立执行 M1–M8，记录每次唯一改坏点、具体失败断言、恢复后通过及源码摘要，漏检退回补测。
- [x] 4.2 审查最终差异；执行 `node scripts/verify-investment.mjs --record`、`node scripts/verify-investment.mjs --check <回执文件名>`、`openspec validate --changes --strict` 和 `git diff --check`，核对回执与当前源码、无敏感资料及未解释失败，记录独立结论后勾选。仅向独立分支上传一次并核验远端。
