# 纪律埋点与每日报告

这套东西回答一个问题：**交易团队是不是在按纪律做事**，而不是账户今天赚了多少。

## 数据从哪来

插件本来就把票据生命周期写进 `audit.jsonl`。三个事件补上了纪律需要的字段：

| 事件 | 新增字段 | 含义 |
| --- | --- | --- |
| `ticket.proposed` | `pipeline`、`thesisChars`、`stopPrice`、`targetPrice` | 提案时归属哪条管线、理由多长、有没有止损/目标价 |
| `ticket.reviewed` | `pipeline`、`symbol`、`notional` | 审批结论落在哪个标的、名义金额多少 |
| `ticket.executed` | `pipeline`、`symbol`、`notional`、`venue` | 真正提交到哪个场地、多少钱 |

没有这些字段的历史行会被报告标成 **未埋点**，既不算好也不算坏——不能拿旧数据的 0 字理由去指责当时的交易。

## 打分

每条已执行且有埋点的票据算五项，按管线取平均：

| 项 | 权重 | 判定 |
| --- | ---: | --- |
| 设置止损价 | 30% | `stopPrice != null` |
| 设置目标价 | 15% | `targetPrice != null` |
| 理由 ≥ 40 字 | 15% | `thesisChars >= 40` |
| 至少一条证据 | 15% | `evidenceIds.length >= 1` |
| 未超单笔上限 | 25% | `notional <= pipeline.caps.maxNotional` |

纪律分 = 五项加权和 × 100。它衡量过程，不衡量盈亏；盈亏在 `lb_performance` / `lb_outlook`。

## 每日运行

```bash
node scripts/discipline-report.mjs              # 今天
node scripts/discipline-report.mjs --days 7     # 一周汇总表 + 今天明细
node scripts/discipline-report.mjs --json       # 给 agent 消费
```

输出写到 `~/.dsh/longbridge-trader/discipline/`：

- `YYYY-MM-DD.md`：给人看的日报（提案/通过/执行/驳回、逐管线表、违规项）
- `YYYY-MM-DD.json`：给 agent 读的结构化版本
- `teams.json`：管线 ↔ 团队映射

报告只读文件，不联网、不碰券商。

## 红线项

报告里的「违规项」是硬约束，不是建议：

- 执行了却没有止损价
- 理由短于 20 字
- 名义金额超过该管线 `maxNotional`

每天看一次；同一管线连续三天违规，应当暂停该团队而不是继续加钱。

## 保护策略在券商模拟盘里的真实状态

`watchdog.protections` 需要**平仓历史**来数连亏、算回撤。长桥模拟盘（broker-paper）模式读不到券商自己的平仓流水，所以：

- 保护锁**不会**因券商模式的交易自动触发；
- 本地模拟盘（paper）的平仓会正常喂给保护策略。

切到本地模拟盘训练时，可在 `config.json` 打开：

```json
{
  "watchdog": {
    "protections": {
      "stoplossGuard": { "enabled": true, "tradeLimit": 3, "lookbackDays": 7, "stopDays": 1 },
      "maxDrawdown": { "enabled": true, "maxDrawdownPct": 8, "lookbackDays": 30, "stopDays": 1 },
      "cooldown": { "enabled": true, "stopDays": 1 }
    }
  }
}
```

改完需要重启 DSH 才会加载。券商模拟盘里保护策略更接近「只记录、不拦截」，纪律报告和人工复核才是主要约束。
