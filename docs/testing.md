# 测试与覆盖率

三层测试，一层管一类风险。全部用 `node:test` 以外的零依赖写法，跑法一致：`node <file>`。

## 1. 契约层（端到端，`test/*.mjs`）

| 套件 | 管什么 |
| --- | --- |
| `load.mjs` | 插件能被 `apply()` 装上，默认 `full` 暴露下 25 个工具全部注册 |
| `exposure.mjs` | 工具暴露策略真的落到注册层：full 25 / read-only 8 / custom 按组 / 非法值降级 read-only / paper-only 写进 `lb_status` |
| `smoke.mjs` | 每个工具接受空参数时不崩，核心工具在场 |
| `gates.mjs` | 风控闸门：限额、池、管线、手数、时段、重复单、拆股重算 |
| `render.mjs` | `client.js` 在 stub React 下能渲染，格式化函数正确 |
| `panel.mjs` | 面板四个视图 + 三种模式的快照契约（`capabilities`、`orders.source`、`performance.source`） |
| `modes.mjs` | 券商业绩 FIFO 复算、券商巡检的止损/止盈/MAX_HOLD 边界 |
| `flow.mjs` | 提案 → 审核 → 执行 → 撤销的完整票据流程 |
| `broker.mjs` | 长桥模拟盘的账本隔离与拒绝路径 |
| `parity.mjs` | 回测/模拟/实盘的能力矩阵、手数、费用与保护边界（T6.2） |
| `fuzz.mjs` | 固定 seed 的撮合不变量：任意下单序列不出现负仓、超卖或现金为负（T6.3） |
| `replay.mjs` | 同一份 candle 重放两次逐字节一致，费用确实计入（T6.4） |

## 2. 白盒层（`test/unit/*.mjs`，一模块一文件）

每个文件只 import 一个 `lib/` 模块，用 `test/unit/_harness.mjs` 的 `suite()` 组织：

```js
import { suite } from './_harness.mjs'
const s = suite('paper')
s.test('买入手数按整手向下取整', () => { /* assert */ })
await s.run()
```

约定：

- 每个导出至少一条正常路径 + 两条边界/失败路径；
- 断言**具体值**和**错误码**，不写 `assert.ok(x)`；
- 不联网：涉及券商/CLI 的分支只测参数校验与提前返回；
- 临时文件用 `s.dir()` / `s.json()`，不污染 `~/.dsh`。

一次跑全部：`bash scripts/test-unit.sh`（一文件一进程，避免模块级缓存串味）。

## 3. 黑盒层（`test/blackbox/*.mjs`）

`_env.mjs` 按宿主的方式装机：临时 `USERPROFILE`、stub `dsh-tools`、`apply()` 一次，然后把插件注册的 routes 接到一个真实的 `http.createServer` 上。测试文件**不 import `lib/`**。

- `http.mjs`（16 项）：3 条路由的成功与失败面——鉴权 fail-closed（`AUTH_UNAVAILABLE`）、跨域（`CROSS_ORIGIN`）、Content-Type（`NOT_JSON`）、坏 JSON（`INVALID_JSON`）、非对象（`INVALID_REQUEST`）、64KB 上限（`BODY_TOO_LARGE`）、方法不符（405 + `allow`）、未知动作（`BAD_ACTION`）、模拟盘 token 缺失（`PAPER_TOKEN_REQUIRED`）、实盘确认词（`CONFIRM_REQUIRED`）、dispose 后路由消失。
- `tools.mjs`（11 项）：25 个工具的清单与参数约束、空参数下"要么返回文本要么带码拒绝"、`[CODE]` 可分支、确认词提示、结果里不出现模板占位或 `undefined`。
- `directives.mjs`（7 项）：`fields` 裁剪与未知字段、`detail=brief|full`、平仓绕过 focus/仓位上限、重复提案拒绝。
- `protections.mjs`（3 项）：止损守卫触发后拒绝新开仓、平仓放行、`lb_status` 显示锁定。
- `lifecycle.mjs`（2 项）：部分成交撤单返回 `filled/remaining` 且回滚未成交额度；孤儿 journal 在 `lb_status` 列出。
- `venue.mjs`（3 项）：本地模拟与券商账户的当日额度互不影响，`paperOnly` 隔离。

一次跑全部：`bash scripts/test-blackbox.sh`。

## 4. 覆盖率

```bash
bash scripts/coverage.sh          # 跑全部套件 + 生成报告
cat coverage/coverage.md
```

为什么分两段（`coverage.sh` + `scripts/coverage.mjs`）：

1. `NODE_V8_COVERAGE` 只在进程启动时读环境变量，所以要逐个套件以该变量启动 —— 一个 shell 循环最省事，也能让每个套件保留自己的 `USERPROFILE`。
2. 解析必须单独跑：本环境的 node 进程**不能 spawn 子进程**（EPERM），所以"node 里 fork 一堆 node"的方案不可行。

解析的关键坑：V8 的 coverage ranges 是**嵌套**的（函数级 range 覆盖整个函数且 count>0）。第一版把 range 内所有行都算成已覆盖，结果全员 100%。现在按"行首非空白字符所在的**最内层** range 的 count"判定，偏移用 **UTF-16 code unit** 换算——V8 报的就是 UTF-16 偏移，早先按 UTF-8 字节换算，含中文注释的文件（如 `paper.js`）行归属会漂移。

另一个坑：同一个文件会被多个套件加载（有的还带 `?unit=` 查询串强制新实例），而 V8 在不同进程会给同一源码不同的块形状。跨 dump 合并 range 会让一条 count=0 的块盖住另一个进程里已执行的行（曾把 99.1% 的 `reconcile` 报成 84.2%）。现在逐 dump 独立判行、再对已覆盖行取并集；同起点多条 range 取 `count` 最大值。`node scripts/coverage.mjs --gate` 校验：每个自由 `lib/` 模块 ≥90%、外部适配器 ≥80%、自有代码 ≥85% 回归下限。

### 当前数字（最后一次全量）

| 文件 | 行覆盖 |
| --- | --- |
| 全部 | **93.9%**（22,125/23,574，171 文件）；**自有代码 96.4%**（21,798/22,617，排除第三方 `vendor/`） |
| `index.js`（组合根） | 89.5%（3,398/3,798） |
| `vendor/longbridge/index.js`（第三方胶水） | 34.2% |
| 外部适配器 `sdk.js` / `evidence.js` / `vault.js` / `tooling.js` | 84.6% / 87.1% / 93.9% / 98.5%（gate 要求 ≥80%） |
| 其余 `lib/` 自由模块 | 全部 ≥90%（绝大多数 100%；`reconcile` 99.1%、`protections` 96.7%、`ticket-state` 96.8%、`order-truth` 100%、`reconcile-gate` 100%） |

检查条数：契约层 169 条（load 25 · architecture 4 · exposure 6 · smoke 16 · gates 61 · render 5 · panel 6 · modes 13 · flow 20 · broker 6 · parity 4 · fuzz 1 · replay 2），白盒 1770 条（170 个文件），黑盒 85 条（14 个文件：http 16 · tools 11 · directives 7 · fields 4 · protections 3 · lifecycle 3 · venue 3 · live 14 · routes 6 · admin 7 · watchdog-run 2 · errors 5 · market-open 2 · exposure 2）。

看数注意：

- `client.js` 是生成物，不纳入统计；`ui/**` 由 `render.mjs`/`panel.mjs` 用 stub React 覆盖。
- `index.js` 是组合根（4,004 行，仍有 80 余个闭包），只能靠契约层 + 黑盒层覆盖；2026-11-29 起已把纯函数/展示/计算类助手逐步迁到 `lib/`（见 `docs/modules.md`），剩下的闭包按 `docs/architecture-review.md` §4 继续拆。
