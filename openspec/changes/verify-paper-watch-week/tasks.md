# Tasks

只在 `longbridge-flash/longbridge-trader` 独立副本，按 [规范](specs/paper-watch-week/spec.md) 和 [设计](design.md) 执行。开发仅由明确授权的 DeepSeek 4.1 Flash 实施；主代理指导、独立验收。每一步在 `docs/investment-acceptance.md` 追加编号、命令、预期/实际、失败与未验边界，实测后再勾选并回读进度。所有输入限临时合成账本与检查库。不得清理前序改动、连接券商、启动插件/调度、操作真实账本或代签验收。

## 1. 固定基线与逐日证据（D1、D2）

- [x] 1.1 执行 `git status -sb`、`node scripts/verify-investment.mjs --check run-2026-12-15T02-02-31-421Z.md`、`node test/unit/check-paper-watch.mjs`、`node test/unit/watch-history.mjs`。记录指纹及现有 14/14、20/20 基线；若不匹配先核对差异，不覆盖前序实现。
- [x] 1.2 在 `test/unit/check-paper-watch.mjs` 用独立临时库加入 W2、W3 正常与边界样例。运行该脚本，记录新断言在旧行为下因无周复核能力失败，不能以导入、路径或时钟错误代替。主代理核对预期值后再实现。
- [x] 1.3 在 `scripts/check-paper-watch.mjs` 或同目录纯模块实现周起止、日历分段和逐日分时汇总。复跑 W2、W3，核对周五未结束、周一零点七日和下一分钟单日、620/660、0/330、328/330、最长缺口与零盘中口径；将时间边界写入 `docs/investment-goals.md` 的 B01/B02 说明。
- [x] 1.4 补齐并验证来源、日期、同日分段、计数和缺口一致性检查。逐一破坏 W3 的末日证据、日期顺序、分段、计数或缺口区间，确认拒绝，每项配一个合法对照；保留整日无采样但日历存在的结果。记录具体拒绝样例。

## 2. 切换、恢复与中文解释（D3）

- [x] 2.1 补充 W4 并实现四类切换的逐日明细和周合计。执行 `node test/unit/check-paper-watch.mjs`，逐类验证时间未到、缺前/后/双侧、60000/60001、重合失败和异常、错位或计数不符；完整默认周切换 20 次。
- [x] 2.2 补充 W5 并投影全时段恢复。按相同当周数据、有无上周锚点分别复跑，核对恢复 1/0、当周覆盖相同；再验多次恢复保留最近一次、越界时间拒绝。记录无恢复不能等同持续在线。
- [x] 2.3 完成中文摘要并在目标文档写入字段解释。用 W2–W5 断言无盘中记录、前一日缺失、全周有记录但有异常三类摘要，核对具体日期、分钟、风险及恢复提示，不出现安全或盈利结论。

## 3. 命令接入与兼容（D1、W1）

- [x] 3.1 用原凭证入口接入末尾 `--hk-week`，加入 W1 子进程测试。按默认→带原 SHA 周模式→收盘→截止外追加→重复顺序核对指纹、输出白名单、中文、只读和幂等；记录可以在临时样例执行的命令及摘要。
- [x] 3.2 验证混用、错位、重复、未来、保留期外、缺库、损坏、错误指纹、仅异账户或测试时钟、内部日周矛盾各自退出 1、stdout 空、stderr 脱敏。逐次比对目录清单和输入字节，无新副文件。复跑原有收盘与默认测试并记录结果。

## 4. 主代理独立复验与交接（D4）

- [x] 4.1 主代理用独立进程分别注入 D4 三个单点错误，逐项记录命中一次、对应 W2/W4/W3 的失败和退出码。恢复普通进程，系统 Node 与桌面 Node 分别执行 `test/unit/check-paper-watch.mjs`、`test/unit/watch-history.mjs`、`test/blackbox/simulator-observe.mjs`，核对明确输出、退出码和无探针残留。
- [x] 4.2 执行 `node scripts/verify-investment.mjs --record` 和 `node scripts/verify-investment.mjs --check <新凭证文件名>`，要求原 15 目标、67 条命令全部通过且指纹一致。执行 `git diff --check`、`git status -sb`、`openspec validate verify-paper-watch-week --strict`，检查变更范围、W1–W5 证据及未实测项。保留旧凭证，明确真实连续周观察另验，不自动归档、提交、合并或推送。
