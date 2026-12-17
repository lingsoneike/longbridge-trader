# Tasks

在 `longbridge-flash/longbridge-trader` 副本根目录执行。由获授权的 DeepSeek 4.1 Flash 实施，主代理独立复验。每项对照 [规范](specs/paper-rebinding-verification/spec.md) 和 [设计](design.md)，实测后在 `docs/investment-acceptance.md` 追加编号、命令、预期与实测，再勾选。缺证据保留未完成；不得改业务代码使测试通过。

## 1. P1 — 独立覆盖旧草稿的两个入口（M1–M3）

- [x] 1.1 记录 `git status -sb` 以及 `index.js`、`lib/team/agent-paper-{management,approval,binding,confirmation}.js` 各文件 SHA256。执行 `node scripts/verify-investment.mjs --check run-2026-12-14T16-28-57-771Z.md` 和 `node test/blackbox/broker-paper-operator.mjs`，分别核实旧凭证匹配与 15/15 基线；若不符先核对前序未提交实现，不覆盖工作区。
- [x] 1.2 在 `test/unit/agent-paper-management.mjs` 为两种操作分轮验证失效后不查列表直接取用、独立列表过滤、到期前 1 ms 和恰好到期。执行 `node test/unit/agent-paper-management.mjs`，核实失效取用为空、有效只成功一次，不能由上一次清理代替本次验证。
- [x] 1.3 在 `test/blackbox/broker-paper-operator.mjs` 落实 D1 的 12 格；分别打印或标识操作、原因、首个动作。运行 `node test/blackbox/broker-paper-operator.mjs`，逐格核对 6 个直接确认 409 及精确错误码、6 个列表 200 且无旧编号、开关不变、写入增量为零。另验 M3 新编号、截止前、非本人、跨计划和脱敏对照。
- [x] 1.4 执行 D4 的 P-M 内存探针，确认只破坏取用清理时直接确认用例失败、独立列表通过。普通进程复跑 1.2–1.3 全绿，核对业务摘要；追加 A04/B03 记录，明确此前先读列表不等于验证直接确认。

## 2. P1 — 区分新审批阻塞和旧执行误用（A1–A3）

- [x] 2.1 在 `test/unit/agent-paper-approval.mjs` 按 D2 建立先有效后失效的旧批准，用同一委托的新配对重新审批。执行 `node test/unit/agent-paper-approval.mjs`，验证旧许可失效、新批准可用且仅一次；保留原有范围、过期、重放断言。
- [x] 2.2 在操作员黑盒中将撤单、改价拆为可分别报告的用例。运行 `node test/blackbox/broker-paper-operator.mjs`，确认 A1 已批准未提交 → A2 旧执行拒绝零写入 → A3 新执行成功一次、重复不再写入。核对订单状态、价格、调用次数和失败阶段，保留直接授权与未知结果不重试用例。
- [x] 2.3 分别执行 P-A、P-E，两种操作逐一记下首个失败、状态码或工具错误及写入差值。P-A 应停在新审批 409；P-E 须先证明新审批成功，再验证旧执行异常。正常进程复跑 2.1–2.2 并比对摘要；追加历史勘误，不把未运行的后续步骤写成已复现。

## 3. P2 — 合并重复测试操作并验证异常清理（V1）

- [x] 3.1 在同一黑盒文件归并换绑用例的配对、撤权、挂单、管理动作和快照读取，统一仅一份 `holdFirstRead`。审查差异确认未把隐式列表查询带入直接确认路径；重跑 `node test/blackbox/broker-paper-operator.mjs` 对比重构前后逐项覆盖和计数，不以行数下降作为通过条件。
- [x] 3.2 为首读未到、调用提前结束、等待中抛错加入有界失败和清理。隔离注入三种异常，验证报告对应阶段、非零退出且后续独立用例可正常读取；正常黑盒连续运行两次均通过，记录退出状态、资源恢复与未验边界。

## 4. 综合复验与交接（V2）

- [x] 4.1 系统 Node 和桌面内置 Node 分别执行 `test/unit/agent-paper-management.mjs`、`test/unit/agent-paper-approval.mjs`、`test/unit/agent-paper-binding.mjs`、`test/unit/agent-paper-confirmation.mjs` 和 `test/blackbox/broker-paper-operator.mjs`。桌面用独立 PowerShell 进程设置 `$env:ELECTRON_RUN_AS_NODE='1'` 后以 `& $env:DSH_NODE_EXECUTABLE <脚本>` 执行。逐项记录版本、实际用例数和退出码；运行时缺失不得替代或勾选。
- [x] 4.2 主代理独立复跑关键路径与三组探针；在无探针的普通进程执行 `node scripts/verify-investment.mjs --record` 后用 `node scripts/verify-investment.mjs --check <新凭证文件名>` 核对。验收须保留原 15 个目标、67 条命令且全部通过；追加新凭证、实测摘要、失败及未验项，旧凭证不覆盖。
- [x] 4.3 对比 1.1 基线，确认业务文件哈希一致、无探针残留、无越界增量。运行 `git diff --check` 和 `openspec validate harden-paper-rebinding-tests --strict`，核实 M1–M3、A1–A3、V1–V2 各有对应证据；输出待审结论，不自动归档、提交、合并或推送。
