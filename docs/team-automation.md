# 团队自动化部署方案 v1

目标：新增一条管线/团队时，从「写一份 spec」到「定时循环跑起来」是一条可重复、可审计、可回滚的流水线，而不是每次手工开 10 次会话、拼 10 份提示词。

## 1. 非目标

- 不做插件内的 cron/调度器：调度归 DSH，插件只负责交易权限与账本。
- 不做实盘自动开通：实盘、提额、改白名单仍然只能由人在面板完成（`HUMAN_ONLY` 是产品边界，不绕）。
- 不做无 LLM 的全自动交易：信号与判断仍由 agent 做；脚本只做校验、落盘、对账。

## 2. 现状约束（设计必须绕开的坑）

| 约束 | 影响 |
| --- | --- |
| `lb_pipeline create/update`、`lb_crew open` 等工具一律 `HUMAN_ONLY` | 部署不能靠调工具建管线，只能写文件 + 插件重载 |
| 插件只在启动时 `apply()` 读 `pipelines.json`/`crews.json` | 改文件后必须重启 DSH，或给插件加“重载”信号 |
| DSH 的 agent、schedule 只能由 **agent 工具调用**创建，没有对外 HTTP/CLI | 部署的最后一公里必须由一个 provisioner agent 执行 |
| subagent 是一次性任务，靠 `send_message` 续命；会话失联即角色丢失 | 角色必须可重建，不能当作有状态服务 |
| 定时任务 `new_once` 串行投递，但 lead 的后续轮次不是投递 | 需要 cycleId 幂等，防止手动触发与定时轮次重复下单 |
| broker-paper 不限额 | 自律上限只在提示词里，必须在 spec 里显式声明并被报告校验 |

## 3. 分层

```
Team Spec (YAML, 单一事实源)
      │
      ▼
Provisioner agent（一次性会话）── plan/apply ──▶ pipelines.json / crews.json
      │                                   └──▶ schedule_create（每团队一条）
      ▼
Runtime：lead + r/t/k/i 四角色（同一会话树，inactive 常驻）
      │
      ▼
交易链路：lb_propose → lb_review → lb_execute_ticket（crew 凭证强制）
      │
      ▼
Learning：decisions.jsonl → 每周 learn-report → rules.json / prompts
      │
      ▼
Guardrails：硬约束进提示词 + 执行前复查 + 报告校验
      │
      ▼
Observability：lb_observe / team-cycle.log / discipline-report / supervisor
      │
      ▼
Kill switch：crew close（权限）+ schedule pause（运行）+ 全局停火脚本
```

## 4. Team Spec

一条管线一个文件，放 `longbridge-trader/teams/<pipeline>.yaml`，部署器只认这个目录。

```yaml
pipeline: PL000010
name: 港股AI算力短线
pool: short
theme: 港股AI算力短线
capital: 60000
currency: HKD
kind: equity
riskLevel: high
symbols: [700.HK, 9988.HK, 0981.HK, 1810.HK]
crew:
  name: AI算力短线团队
roles: [researcher, trader, risk, inspector]
schedule:
  timezone: Asia/Hong_Kong
  weekdays: [MO, TU, WE, TH, FR]
  window: ["09:30", "16:00"]
  everyMinutes: 30
  pilotUntil: 2026-11-30T16:00:00+08:00
limits:
  maxOrderNotional: 3000        # 自律上限，严于管线 caps
  maxOrdersPerCycle: 1
  maxOrdersPerDay: 3
  requireStop: true
  requireTarget: true
  minThesisChars: 40
  minEvidence: 1
  chasePct: 1.0
discipline:
  reportDaily: true
  minScore: 60
```

校验（`teamctl plan`）：

- capital 总和不超过所属池预算（现成 `poolQuotaHint` 规则）；
- symbols 非空、都在允许市场；
- 与已有管线的白名单冲突只告警不阻断；
- maxOrderNotional ≤ 管线 caps.maxOrderNotional；
- 同一 crew 名/凭证不复用。

## 5. 部署流程

1. **plan**：读 spec → 归一化 → 校验额度/白名单/冲突 → 输出 diff（新建/更新/跳过），不写盘。
2. **apply（文件层）**：备份 `pipelines.json`/`crews.json` → 合并写入 → 生成 crew 凭证 → 写 `team-runtime.json` 初始记录 → 打印「需要重载插件」。
3. **reload**：二选一
   - 现状：人重启 DSH；
   - 建议改造：插件监听 `SIGHUP` 或 `reload` 文件，重新 `apply()`，不重启进程（见 §10 开放问题）。
4. **provision（agent 层）**：provisioner agent 按 spec 调 `schedule_create`，把返回的 `scheduleId/sessionId` 回写 `team-runtime.json`；再触发一次 `send_message` 做冒烟（可选）。
5. **verify**：`lb_pipeline list` 含新管线、`lb_crew list` 含新团队、`lb_observe` 正常、第一轮循环在 35 分钟内出现。
6. **activate**：`team-runtime.json` 状态 `active`；此前任何订单都不允许（lead 检查状态）。

## 6. 运行时协议

- **轮次契约**：lead 每轮生成 `cycleId = <pipeline>-<YYYYMMDDHHmm>`；写 `team-runtime.json.cycle = {id, phase, startedAt}`；phase ∈ `research|propose|review|execute|inspect|done|failed`。
- **幂等**：同 cycleId 已有票则跳过提案；手动触发与定时轮次撞车时，后到者只巡检。
- **角色消息**：全部 JSON，字段固定（见 `docs/team-roles.md`）；角色不回传自由文本结论。
- **失败**：任一角色超时 120s 或报错 → `failed` + 错误码，本轮不下单；连续 2 轮 failed → 暂停该团队并告警。
- **重建**：lead 每轮开始 `list_agents`，缺失角色按 spec 重建；重建不重置当日计数（以 `state.json` 为准）。

## 7. L4 经验蒸馏与学习迭代

调度层只保证“跑”，交易层只保证“记账”；没有学习层，10 个团队跑三个月留下的是一堆日志。L4 把 episode 压成规则，并把规则写回下一轮提示词。

### 7.1 蒸馏路径

```
Episode（每笔决策 + 结算结果）
   │  打标签、按结算字段归因
   ▼
Rule（候选：setup / 条件 / 预期 / 失效条件）
   │  样本 ≥ 30 且留出验证通过
   ▼
Strategy（团队级打法，带 prompts/vN 版本）
   │  跨队去重、阈值准入
   ▼
Shared Knowledge（共享教训，只吸收 OOS 成立的结论）
```

### 7.2 三个持久化文件

`decisions.jsonl`：每笔提案一行，结算后补齐结果；事实字段只来自审计与行情，不写自我评价。

```json
{"ticketId":"T...","cycleId":"PL000010-202611301030","pipeline":"PL000010","symbol":"700.HK","setup":"breakout-retest","regime":"range","trigger":"放量站回 20 日线","expectedEdge":1.8,"invalidation":"跌破 378","entry":382.4,"exit":391.2,"mfePct":2.6,"maePct":-0.8,"rMultiple":2.1,"outcome":"win","settledAt":"...","promptVersion":"v3"}
```

`knowledge/<pipeline>/rules.json`：规则状态机 `candidate → active → retired`；只允许 learn-report 建议、人确认后改状态。

`prompts/<pipeline>/vN.md`：提示词带版本，性能按版本切片；换版本必须附前后对比，否则 learn-report 拒绝归因。

### 7.3 两个周期任务

- **每周 learn-report**（扩展现有 discipline-report）：按 setup/regime 分组出胜率、期望 rMultiple、校准差（Brier/delta），输出“保留 / 观察 / 淘汰”建议；参数与规则状态变更仍走人工。
- **每月跨队复盘**：只有样本过阈值且留出验证成立的结论才进入 Shared Knowledge，防止小样本过拟合。

### 7.4 归因规则

只认结算字段：入场/出场价、MFE/MAE、到期时间、rMultiple、是否触发失效条件。agent 的复盘叙述只作为假设来源，不作为证据。晚结算（>24h）标弱样本，不参与规则晋级。

### 7.5 验收指标

| 指标 | 含义 | 通过条件 |
| --- | --- | --- |
| 校准 | Brier / delta 随样本增加 | 30 笔后不劣于基线 |
| 归因 | 按 setup 分组的期望 | 至少 2 组样本 ≥30 且期望 >0 |
| 纪律 | 止损率/理由完整率/超限次数 | 连续 4 周不下降 |
| 迁移 | 同一规则换管线 | 留出集仍有正期望 |

### 7.6 过拟合防护

- 规则晋级样本下限 30，跨队迁移另需 20；
- 每季度强制淘汰 20% 表现最差的 active 规则（防止规则只增不减）；
- prompt 版本同时最多保留 3 个，旧版本只读；
- learn-report 不给“综合分”，只给分组统计，避免用单一分数掩盖样本不足。

## 8. 调度拓扑

| 方案 | 优点 | 缺点 |
| --- | --- | --- |
| 每团队一条 schedule（推荐） | 隔离、单条暂停、失败不扩散 | 10 条任务要统一管理 |
| 单 dispatcher 串行跑 10 队 | 任务少 | 一轮 10 队串行，turn 过长，一队卡住全停 |

选每团队一条，另加**一条 supervisor 日任务**：检查每队最近一次 cycle 是否在窗口内、token 年龄、纪律分，异常才告警。

## 9. 控制面：teamctl

脚本负责能确定性完成的部分，agent 负责必须用工具的步骤。

```bash
node scripts/teamctl.mjs plan   --spec teams/PL000010.yaml
node scripts/teamctl.mjs apply  --spec teams/PL000010.yaml   # 写文件+备份+runtime 记录
node scripts/teamctl.mjs status --all                        # 读 runtime + audit 汇总
node scripts/teamctl.mjs pause  --pipeline PL000010          # 标记 runtime.paused，lead 自检
node scripts/teamctl.mjs kill   --pipeline PL000010          # 标记 + 提示 crew close/schedule 暂停
```

真正调 `schedule_create`/`schedule_edit` 的动作由 provisioner/supervisor agent 做，`teamctl` 只产出待执行清单（JSON），避免脚本假装能调 DSH。

`team-runtime.json`（每团队）：

```json
{
  "pipeline": "PL000010",
  "crewId": "CR000006",
  "scheduleId": "schedule-...",
  "sessionId": "session-...",
  "status": "active|paused|retired",
  "agents": { "researcher": "r-pl10", "trader": "t-pl10", "risk": "k-pl10", "inspector": "i-pl10" },
  "cycle": { "id": "PL000010-202611301030", "phase": "done", "startedAt": "..." },
  "lastCycleAt": "...",
  "lastResult": "no-trade|filled|rejected|failed",
  "consecutiveFailures": 0
}
```

## 10. 自动化边界

- **可自动**：写 spec、校验、写管线/团队、生成提示词、建调度、重建角色、日报、状态巡检。
- **需人确认**：首次把团队从 `paused` 切 `active`；提额/改白名单；切实盘。
- **永不自动**：实盘开通、`HUMAN_ONLY` 工具、绕过 crew 凭证、自动补仓/加杠杆。

## 11. 失败与恢复

| 故障 | 表现 | 恢复 |
| --- | --- | --- |
| DSH 重启 | 角色丢失、schedule 保留 | lead 下一轮重建角色；插件重载读文件 |
| 会话丢失 | 投递报 session 不存在 | provisioner 重建 schedule，sessionId 回写 |
| 插件未重载 | `PIPELINE_UNKNOWN` | 提示重启/触发 reload，本轮安全退出 |
| token 轮换 | 旧令牌 `CREW_SCOPE`/无效 | 更新 spec 凭证 → 重建 schedule prompt |
| 连续失败 | `consecutiveFailures ≥ 2` | 自动 `paused`，等人工 |
| 手动触发撞车 | 同 cycleId 重复票 | 幂等检查，后到者只巡检 |

## 12. 观测 SLO

- 每队每 35 分钟至少 1 次 `cycle.done`（窗口内）；
- 单队日订单 ≤ 3，单笔 ≤ maxOrderNotional；
- 纪律分 ≥ minScore，连续 2 天低于阈值 → 告警；
- token 年龄 > 30 天或 crew 无活动 7 天 → 告警。

## 13. 分阶段落地

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| P0（当前） | 单团队手工部署 + 手动触发一次 | 四角色可唤醒、no-trade 也留痕 |
| P1 | Team Spec + `teamctl plan/apply` + provisioner 建 schedule + `decisions.jsonl`/`learn-report` 最小闭环 | 一条命令复现 PL000010，且每笔决策可追溯、每周有分组统计 |
| P2 | 10 团队批量部署 + supervisor 日检 + `rules.json` 状态机 | 10 队独立循环，规则可晋级/退役 |
| P3 | 插件 reload 免重启 + 自动重建 session + 跨队蒸馏与季度淘汰 | 重载后 5 分钟恢复；共享知识只吸收 OOS 成立结论 |

## 14. 开放问题

1. **插件重载**：加 SIGHUP/文件监听是否可接受？这决定部署是否必须重启 DSH。
2. **凭证存放**：spec 里是否允许写 crew token（当前策略是写在 schedule prompt 里）？若要避免明文，需插件提供“按 crewId 取 token”的工具。
3. **成本**：10 团队 × 12 轮/日 × 5 次模型调用 ≈ 600 次/日；是否需要“无信号不唤醒”（daemon 预筛）来降本。
4. **实盘灰度**：是否允许同一 spec 生成 broker-paper 与 live 两套，且 live 强制人工激活。
5. **学习阈值**：规则晋级样本下限（30）与跨队迁移门槛（20）是否按管线/频率调整？共享知识是否允许跨团队默认可见。
