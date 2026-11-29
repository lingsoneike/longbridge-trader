# Token 预算与工具输出

模型看到的每个字符都在花上下文。这个插件返回的是给人读的表格，容易在
「20 个持仓 + 全部字段 + 一段说明」上失控，所以输出层有三道闸，都是**默认紧、
显式放宽**。

## 1. 列表默认 20 条

`lb_positions`、`lb_orders`、`lb_status` 的列表默认只返回 20 条。要更多就传
`limit`（`truncateList` 夹在 1–100）。被截断时回答末尾会写：

```
（已截断：返回 20/37 条，用 limit 收窄或翻页。）
```

看到这句话意味着**没有拿到全部数据**，不要把它当成完整清单下结论。

## 2. `fields` 只取需要的列

三个工具支持 `fields`，未知字段会直接报 `[UNKNOWN_FIELD]` 并列出可用字段，
不会静默返回空表：

| 工具 | 可用字段 |
| --- | --- |
| `lb_positions` | `symbol` `symbolName` `side` `quantity` `avgCost` `lastPrice` `marketValue` `unrealizedPnl` |
| `lb_orders` | 随账本而变：`id` `symbol` `side` `quantity` `price` `status` `createdAt`（模拟盘另含 `filled`；券商单另有 `remark`） |
| `lb_quote` | `symbol` `lastDone` `prevClose` `changePct` `open` `high` `low` `volume` |

例：只看代码和数量，`lb_positions(fields: ["symbol","quantity"])` 输出从八列
缩到两列；一屏能放下的标的数随之翻几倍。

## 3. `lb_brief` 默认 `detail: "brief"`

简报只给模式、凭证、现金、按币种汇总、委托计数和关注行情；逐仓明细要点名
`detail: "full"` 才返回，或直接用 `lb_positions`。这样「我账户怎么样」这种
问题不会顺手灌进整张持仓表。

## 4. 兜底：单条回复 24 KB

`lib/tooling.js` 在 `tool()` 包装层对最终字符串做一次 `clampToolText`：超过
`MAX_TOOL_BYTES = 24_000` 字节就按 UTF-8 边界截断并附一句

```
…（输出超过 24000 字节，已截断；用 fields / limit 收窄。）
```

这是最后一道防线，不是正常路径——真被它截断时应该改用 `fields`/`limit`/
`detail`，而不是在截断文本里猜数据。

## 5. 不做的事

- 不返回分页 token：插件是本地工具，翻页用 `limit` + `symbol` 过滤就够；分页
  游标会让模型误以为数据是完整快照。
- 不在每条回复里重复完整配置：配置在 `lb_status` 汇总，其他工具只在出错时
  复述相关的那一条。
- MCP 注解（`readOnlyHint` 等）：`lib/tool-catalog.js` 已经为每个工具记了
  `risk`/`mutating`，但当前 `dsh-tools` 的 `defineTool` 形状没有注解字段，
  所以这些元数据只用于文档、快照测试与只读暴露过滤，未写进注册定义。
