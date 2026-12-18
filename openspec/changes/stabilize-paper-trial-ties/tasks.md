# Tasks

所有工作只在独立副本完成，用固定时钟、临时目录和合成数据。开发由 DeepSeek V4.1 Flash 执行，交叉复核仅用明确指定的非 GPT 模型；除指定开发者外子代理只读。各项验证后逐项勾选，保留失败证据。只有主代理负责最终评价和 Git 上传，禁止触达真实账户、调度、授权或部署。

## 1. 固定选样反例（开发）

- [x] 1.1 将验收记录“待修复 D01”的夹具和互换盈亏的 S2 写入 `test/unit/paper-trial.mjs`，锁定两组具体误差、资格、入选周及质量统计；执行 `node test/unit/paper-trial.mjs`，在 `docs/investment-acceptance.md` 记录旧版两组相反方向的断言失败。
- [x] 1.2 在同一单测补 S3 六种排列、晚 1 ms、无并列、排除项和不足 500 的对照；运行该单测，核实非等长编号按完整字符串比较，核对入选的决策周，不能只看计数。
- [x] 1.3 补齐 S4 同标的歧义、跨标的独立、重复 ID 和训练边界并列；单测核对既有排除计数、LEDGER、OVERLAP 及不可试用，记录修复前应保持不变的结果。

## 2. 修复有效回合入选顺序（开发）

- [x] 2.1 仅在 `lib/paper-trial.js` 有效样本入选处落实结束时刻、完整卖单编号的升序规则，先定序再截断。执行 `node test/unit/paper-trial.mjs`，逐项核对 S1–S4 和旧 F1–F4；确认原始成交、确认摘要及学习模块未改。
- [x] 2.2 更新 `docs/investment-goals.md` D01/D02 规则，替换旧顺序局限并保留历史证据。对照验收记录重跑反例，记录原序、交换及倒序的一致结论；检查 15 个目标编号不变。

## 3. 确认隔离和交接（开发）

- [x] 3.1 在 `test/blackbox/paper-trial.mjs` 加 S5 可回滚及可试用两套夹具，运行 `node test/blackbox/paper-trial.mjs`，分别核对只读观察后恢复 400、首次提交检测 409/400、未变更 200/400、公共字段一致、无敏感信息、拒绝时库和账本不变及假券商零写入。
- [x] 3.2 复跑上述单测和黑盒、`node test/unit/learning.mjs`、`node test/unit/paper-evaluation.mjs`、`node test/unit/observe.mjs` 及 `openspec validate stabilize-paper-trial-ties --strict`。在验收记录逐项列明版本、预期和结果，核对仅涉及本清单、两份文档、一份运行时代码和两份测试，移交主代理。

## 4. 交叉复验与最终裁定（主代理）

- [x] 4.1 分派独立复算、权限复核及反向测试，主代理复现争议并按设计独立执行 M1–M6；逐一核实单点命中、预期断言失败及文件摘要未变。系统与桌面内置 Node 各运行 3.2 五套测试，核对两个不同结论的对照及旧周报、确认语义，记录结果，漏检退回修复。
- [x] 4.2 复核最终差异与权限，执行 `node scripts/verify-investment.mjs --record`、`node scripts/verify-investment.mjs --check <回执文件名>`、`openspec validate --changes --strict` 和 `git diff --check`，核对未泄露私人数据、无未解释失败，记录验收及边界后再勾选。
