# Tasks

在独立 Flash 副本执行。1–3 仅由指定 DeepSeek 4.1 Flash 实施，4 由主代理独立复验。只用合成账本、临时库和假券商，不接触真实账户、主仓库或部署配置。逐项验证后勾选，不由开发者代签复验。

## 1. 先复现已观察变化后仍能确认（Flash）

- [ ] 1.1 在 `test/unit/paper-trial.mjs` 加 T1/T2：分别测试原始把握微变、增加回合、另一实例变更、回滚库消失。用 `node test/unit/paper-trial.mjs` 验证旧版在恢复后首个旧确认处断言失败，并记录实际代次。
- [ ] 1.2 同文件加 T3：检查不同 epoch、账户、越界范围、异常读库及一致读取和双时钟边界；分别验证试用和回滚，确认原异常语义保持且反例击中旧版。
- [ ] 1.3 在 `test/blackbox/paper-trial.mjs` 加 T4 两入口 × 两动作独立四格，在临时评分库中复现；用 `node test/blackbox/paper-trial.mjs` 确认旧版在读取失败、恢复后错误接受原确认。将修复前结果、环境和复现命令写入 `docs/investment-acceptance.md`，核对无隐私数据或凭据。

## 2. 中间只读检查作废过期依据（Flash）

- [ ] 2.1 在 `lib/paper-trial.js` 对照已保存的完整范围、评分状态及输入，发现差异时作废原确认而不影响当前报告；复跑 T1/T2 和 T3 范围格，验证恢复、重放均不写入。
- [ ] 2.2 在同一服务覆盖只读检查异常路径，作废后保持原错误；复跑 T3/T4，确认面板读库失败 503、工具读失败、旧确认 400、未观察差异直到提交时才发现则 409 后 400。不得移除提交复核。
- [ ] 2.3 在 `docs/investment-goals.md` 的 D02 写清检查点、失效与恢复语义；核对与规范 4 条要求一致，不宣称连续监控或交易授权变更。

## 3. 恢复后重新预览与回归（Flash）

- [ ] 3.1 在黑盒补 T5 及一致读取对照，验证旧/新/重放 400/200/400、重开后只增一代、不可越权、只读结果不泄露、交易模型与模拟订单不变；复跑完整黑盒，清理临时资源。
- [ ] 3.2 逐个用 Node 执行 `test/unit/paper-trial.mjs`、`test/blackbox/paper-trial.mjs`、`test/unit/learning.mjs`、`test/unit/paper-evaluation.mjs`、`test/unit/research-feedback.mjs`，在 `docs/investment-acceptance.md` 记录 T1–T5 修复前后结果、复验方法和限制；核对 `git diff --check` 与改动范围，不提交或上传。

## 4. 跨入口独立验收（仅主代理）

- [ ] 4.1 独立执行设计 P1–P5 进程内单点探针并核对失败断言及源码摘要还原；系统 Node 和桌面内置 Node 各复跑 3.2 五项，复核黑盒四格以及恢复后新确认；在验收记录中逐项留证。
- [ ] 4.2 执行 `node scripts/verify-investment.mjs --record` 和 `node scripts/verify-investment.mjs --check <新回执文件名>`，确认全部目标通过及摘要匹配；核验 `openspec validate --changes --strict`、`git diff --check`、最终差异、敏感信息和无残留，记录新回执、限制及失败重试情况。仅在全部通过后标记完成。
