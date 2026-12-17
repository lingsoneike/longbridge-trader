# Design

## Context

副本 `flash/isolate-paper-rebinding-requests`，HEAD `6abcd30` 加未提交成果。基准 `b170e1cc698809d8e5b22a227b4903f053c3578f50d8b24e06258978bc367880` 是失败运行摘要，不是验收凭证。见 `docs/investment-acceptance.md` 的 2026-12-17 C02 复验及 [提案](proposal.md)。

`index.js:5008–5014` 注册 → `lib/tools/observe.js:248–277` 序列化 → `lib/tooling.js:74` → `lib/format.js:418,444–458` 统一文本截断。`lib/simulation-watch.js:45–49,83–88` 在本地不可读时仍附历史；`lib/watch-history.js:115–158,252–270` 多期共享缓存，含逐段 periods 及独立的 phases、boundaries。周内逐段数自然增加，即使订单及采样很少也会超限。

## Goals / Non-Goals

**Goals:** 对已获准、可序列化的巡检输出，保留风险来源及当前含义，只压缩传给 Agent 的表示。以最终注册工具而非仅内部函数作验收入口。

**Non-Goals:** 不调整通用文本上限或包装器、不改变 `report`、`events` 等其他视图，不改变工具清单/参数、面板、凭证与历史计算，不写入业务数据。不是所有 JSON 工具的通用修复。不得改短试用测试、跳过 watch、绕过注册工具或将时钟固定在周一来放行。

## Decisions

### D1 在观测处理器内决定输出

在 `lib/tools/observe.js` 的 JSON 分支使用规范化后的 view；先走既有范围检查和单次取数，生成一次 envelope。复用 `MAX_TOOL_BYTES`，计算序列化后的 UTF-8 字节数（含标记与外层），等于上限直接返回。保留 `ok/view/generatedAt/bootId/schemaVersion`，`ok` 沿用取数成功含义，风险看 data。勿从截过的字符串再解析；勿在公共工具层猜格式，否则影响别的视图和文本。不要通过多次取数尝试不同大小。

### D2 有界精简顺序

仅在超限时创建独立输出，不原地修改任何共享对象。增加 `data.truncated:true` 和 `data.omitted:{periods:{previousWeek:数,week:数,day:数},transitions:数}`，均为本次实际未展示的条数；对 preserved 窗口为 0。逐窗口按 previousWeek、week、day 的顺序省去该窗口各市场非空 periods 字段，计数为各市场省略数组长度之和，不是分钟数；缺失或空数组不补造、不删除。每一级包含标记后重新测量，能放下就停止。保留非明细字段，尤其是 phases、boundaries、缺口、恢复时间以及当前 sessions、source、stale、gapAt、unavailable 和各项订单告警。

仍超限才从 transitions 最早记录开始省略，保留能容纳的最长连续后缀（生产最多 32 条），计数对应本快照，不代表全历史；没有原字段不补造。不得削减统计值来配平。若全部明细去除仍超限，改用显式不可用响应：保留外层和 `data` 中已有的合法 mode、at、source、stale、gapAt、pending、overdue、invalid、unknown、unverifiedPaperOrders；设置 `unavailable:true,code:'WATCH_OUTPUT_LIMIT',truncated:true`，保留实际明细省略计数，不返回残缺 coverage 或正常判断。兜底仅携带固定枚举、布尔及有效数字，不回显超长原文；生产 bootId 为有界标识。输出前验证最终字节数。缺省计数不补零。拒绝路径不进入精简。

### D3 固定时钟验收矩阵

|编号|输入及顺序|独立预期|
|---|---|---|
|J1|沿 `test/unit/observe.mjs` 固定时间与 bootId，从完整 envelope 反算可省略明细内填充，构造 23999、24000、24001 字节，包含中文和非 BMP 字符；另测 data 单独未超限|前两者字节完全相等，第三者精简，全部可解析，外层不变；每次 watch 调用一次|
|J2|冻结 day/week/previousWeek、多市场及 32 次切换。分别使上周、本周、今日、切换成为首个可容纳档，再造汇总超限；含空数组、无 coverage、失效和中断|从原数组计算省略数；校验剩余明细、切换后缀和各期告警逐项相等；极端档有错误码，输入未改|
|J3|按 `test/blackbox/simulator-observe.mjs:10–27` 隔离假券商和独立 stateFile，使用 `trialLedger().state`。北京时间 2026-12-14 10:45、15 日 18:38、17 日 15:26、20 日 23:59、21 日 00:00，每点正常→临时文件写入单个左花括号→读取，另在同一进程换周|旧版中间三对均断在 24000；新版本十次均直接 JSON.parse 成功，正常与损坏准确区分，两端小包不变。先快照后工具、反向再读；比较冻结时间下每期统计、文本、完整明细和文件内容。不要要求恢复文件后即时恢复心跳|
|J4|沿 `test/blackbox/paper-trial.mjs:70–79` 的预览→损坏→watch→恢复→旧确认；固定周日另建超限链，保留原动态测试|读取明确 unavailable；旧确认仍 400，不得产生试用或恢复旧令牌|
|J5|沿 `test/blackbox/simulator-observe.mjs:345–405` 的凭证轮换搭建超限券商模拟；另测模式切换、未锁定、来源不匹配|与同源快照逐项对照未知、未核实、待处理，禁止凭证及本地明细串入；原拒绝不变，未新增读写或采样|

## Risks / Trade-offs

- Agent 将省略误当无活动 → `docs/investment-goals.md` B01 说明逐段数据只在预算内完整，优先检查不可用与省略标志；完整数据仍在原授权范围内，不增加查询权限。
- 缓存被裁剪 → 冻结输入、重复读、逆序读、恢复及跨周验证。测试旧版时先验证完整源超限；不锁死动态时间和启动标识对应的精确总长度。
- 误把某周的绿灯当完成 → 固定矩阵加入已纳入回归的现有测试文件，保留 71 条命令。主代理独立做反向探针，不把新时间点通过当作历史通过。无迁移或上线步骤；回退仅撤本变更。
