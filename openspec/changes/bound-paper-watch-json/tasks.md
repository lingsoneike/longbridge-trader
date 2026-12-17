# Tasks

仅在副本 `longbridge-flash/longbridge-trader` 工作。第 1–3 组交给获授权并显式选定的 DeepSeek 4.1 Flash，完成即停在 **8/10**；第 4 组主代理独立执行。每项先在 `docs/investment-acceptance.md` 记录可核实执行身份、编号、环境、命令、预期与实测、失败和未验边界，再勾选。按 [行为规范](specs/paper-watch-json/spec.md) 与 [设计矩阵](design.md) 执行。仅隔离夹具，不访问真实账户、改授权或调度、提交、推送、部署或归档。

## 1. 复现与边界

- [x] 1.1 核对 `git status -sb`、`node -v`、基线复验记录。按 J3 在 `test/blackbox/simulator-observe.mjs` 加十个固定时钟样例，采集每个样例的源大小、注册工具字节数和解析状态再集中断言，运行 `node test/blackbox/simulator-observe.mjs`，证明旧版中间三组两种状态都损坏、两端正常。若基线改变，先解释差异，不回退现有成果。
- [x] 1.2 按 J1 在 `test/unit/observe.mjs` 添加完整外层 23999/24000/24001 字节和多字节测试，核对原始预算、序列化全等及取数次数；运行 `node test/unit/observe.mjs` 确认超限断言在旧版失败。
- [x] 1.3 依 J2 补冻结输入、各级省略、缺失与空数组、32 次切换、极端兜底以及单侧风险非零样例；运行同一单测，记录旧版无法满足的明确断言，不能把导入或语法错误算作复现。

## 2. 仅限巡检 JSON 的输出控制

- [x] 2.1 按 D1、D2 在 `lib/tools/observe.js` 局部实现预算和只读精简，保留外层、汇总、告警和省略数。运行两份第 1 组测试，确认 J1–J3 通过，核实极端兜底不泄露填充哨兵且不清零风险。同步在 `docs/investment-goals.md` B01 说明完整、精简与不可用三种结果。
- [x] 2.2 完成 J3 跨周恢复、相反顺序读取与 J4 固定周日确认失效链，保留 `test/blackbox/paper-trial.mjs` 原有动态路径及所有断言。运行 `node test/blackbox/simulator-observe.mjs`、`node test/blackbox/paper-trial.mjs`，验证完整明细仍在、未增采样、旧确认 400，所有夹具均清理。
- [x] 2.3 补 J5 只读假券商、来源错配和模式拒绝测试，运行观测单测及模拟观测黑盒；对照原快照断言 pending、unknown、unverifiedPaperOrders、文本及未新增外部调用，检查脱敏。记录两种模拟的差异。

## 3. 集成回归

- [x] 3.1 执行 `node test/unit/simulation-watch.mjs`、`node test/unit/watch-history.mjs`、`node test/unit/check-paper-watch.mjs`，核对原时段、边界和历史凭证行为。查 `git diff` 与未跟踪文件，确认未修改公共截断、存储、注册、交易和学习路径，原测试无删减。
- [x] 3.2 执行 `node scripts/verify-investment.mjs`（不带 --record），要求 71/71、15 目标；运行 `openspec validate --changes --strict`、`git diff --check`、`git status -sb --untracked-files=all`，记录摘要与增量范围。任一失败不得放行，不替其他变更勾选。

## 4. 仅主代理独立验收

- [x] 4.1 用独立进程内存单点变异：恢复原始直出、按字符数、只量 data、等于上限也精简、丢弃 unavailable、误清 unknown、错报省略数、原地删除缓存分段。分别记录命中的 J1–J5 行为断言及退出码，确认前后源码哈希一致，无残留探针。系统与桌面 Node 各跑观测单测、模拟观测与试用黑盒，核对固定时钟、周内超限和旧确认拒绝。
- [x] 4.2 复核全量增量与说明，独立运行 `node scripts/verify-investment.mjs --record` 和 `node scripts/verify-investment.mjs --check <新凭证文件名>`，核对 71/71、15 目标、摘要和退出码；重跑严格校验、空白检查，记录仅离线、不证明盈利或授权。

## Workflow follow-up

- 修复验收后由 Flash 回到 `verify-paper-team-attribution` 3.4；主代理再完成该变更 4.1、4.2。两项变更分别验收后，继续过度交易评估和受控学习。不得复用失败运行作为通过凭证。
