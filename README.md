# longbridge-trader

**长桥投资助手 · 当前模拟验证版**：[设计目标与用户体验](docs/investment-goals.md) · [逐步验收记录](docs/investment-acceptance.md)。下文的完整工具目录不代表当前授权；本阶段锁定实盘，长桥模拟只读，不自动交易。

A DeepSeek Harness bundle that gives the model Longbridge (长桥) OpenAPI tools:
quotes, portfolio, simulated orders, and real orders that can only be placed
through a reviewed ticket.

**Paper trading is the default.** A real order needs the mode switched to live (in the
panel or `state.json`), a ticket approved by the static review step, and the one-shot
nonce carried inside that ticket's signature. The bundle also ships a **trading panel** in the Web UI: a sidebar
entry called 交易 that shows the book and flips paper/live.

Two guards go beyond the ticket flow: in **live** mode a proposal whose effective
confidence is below the floor is routed to the simulated book as a **shadow order**
(signed, so it can never become a real one), and the **confidence model itself** is a set
of numbers that is re-fitted from settled shadow orders and forecasts — but only after it
beats the current model on a held-out slice (`lb_learn`).

## Docs

| Doc | What it answers |
| --- | --- |
| [architecture-review.md](docs/architecture-review.md) | how the pieces fit and where the risk sits |
| [business-model.md](docs/business-model.md) | pools, pipelines, tickets, paper/live accounting |
| [modules.md](docs/modules.md) | module-by-module responsibilities |
| [testing.md](docs/testing.md) | test layers, counts, how to run them |
| [parity.md](docs/parity.md) | paper vs broker-paper vs live differences |
| [protections.md](docs/protections.md) | stop-loss guard, drawdown guard, cooldown |
| [security.md](docs/security.md) | threat model, modes, tickets, audit, credentials |
| [token.md](docs/token.md) | response shaping and the byte cap |
| [discipline.md](docs/discipline.md) | discipline instrumentation and the daily report |
| [roadmap.md](docs/roadmap.md) | what is planned and what is done |
| [release.md](docs/release.md) | release-note template |

## Tools

<!-- tools:start -->
| Tool | What it does | Group | Risk | Side effect |
| --- | --- | --- | --- | --- |
| `lb_backtest` | replay ma / rsi / breakout on CLI candles, log the run | market | local | local only |
| `lb_brief` | compressed portfolio snapshot | market | none | none |
| `lb_observe` | read-only diagnostics, team status, trade prints, simulation reports and learning | market | none | none |
| `lb_orders` | today / history / one order | market | none | none |
| `lb_performance` | per-pool fills, win rate, realized P/L, last N days | market | none | none |
| `lb_positions` | positions + cash (paper ledger, the live account via the CLI, and shadow fills) | market | none | none |
| `lb_quote` | batch quotes and optional candles; falls back to CLI / OpenAPI / public feed; may fill local resting orders | market | local | local only |
| `lb_status` | mode, credential source, limits, paper cash, the order flow | market | none | none |
| `lb_cancel_order` | cancel one order | trade | orders | **orders** |
| `lb_execute_ticket` | execute an approved ticket, once | trade | orders | **orders** |
| `lb_guard` | scan stop-loss / take-profit / time stops; apply closes them in paper | trade | local | local only |
| `lb_propose` | create a trade proposal in a pipeline, with a thesis and a quote snapshot | trade | local | local only |
| `lb_rebalance` | plan drift against the pool weights; apply trims in paper | trade | local | local only |
| `lb_review` | static, offline review; signs an approved ticket | trade | local | local only |
| `lb_allocate` | set pool weights or written directives | config | local | local only |
| `lb_crew` | open / list / rotate / close / remove a pipeline's agent team, print its brief | config | local | local only |
| `lb_pipeline` | list / create / update / enable / disable / remove pipelines (money + direction) | config | local | local only |
| `lb_pools` | pool weights, budgets, used/available per currency | config | none | none |
| `lb_evidence` | register / list / drop a source; scores it by domain and age; optional pipeline/crew attribution | intel | local | local only |
| `lb_forecast` | write a settleable prediction, or settle one; optional pipeline/crew attribution | intel | local | local only |
| `lb_learn` | inspect / evaluate / apply / revert the confidence model | intel | local | local only |
| `lb_outlook` | per-pool results, forecast hit rate, Brier, overconfidence audit | intel | none | none |
| `lb_corporate_action` | register a split or dividend on a paper position (paper only) | admin | local | local only |
| `lb_paper_reset` | wipe the local paper ledger | admin | local | local only |
| `lb_vault_seal` | encrypt the plaintext credential file with DPAPI | admin | local | local only |
<!-- tools:end -->

## Market data

Three layers, in order of authority:

1. **Longbridge CLI** — the `longbridge` binary installed on this machine, already logged
   in through OAuth. It needs no App Key: `lb_quote` prints `来源：长桥 CLI（本机已登录）`
   and candles, lot size and history work too. Set `useCli: false` to skip it.
2. **Longbridge OpenAPI** — real-time quotes, candles, depth, brokers, tick-by-tick.
   Used when credentials are configured. `lb_quote` prints `来源：长桥 OpenAPI`.
3. **Public feed (Tencent)** — no credentials needed: last price, previous close, open,
   high, low, volume, change %. `lb_quote` prints `来源：腾讯公开行情（免凭据，可能延迟）`
   and the tool output says what is missing (candles, depth, brokers).
4. **News** — `web_search` / `web_fetch`, then register the source with `lb_evidence` so it
   can cap the confidence. There is no news API wired in yet.

The fallback is read-only: it marks positions to market and can fill resting paper orders,
but live execution still requires a Longbridge quote — without one the executor refuses with
`NO_QUOTE` instead of guessing from a delayed price. Disable it with `publicQuotes: false`.

Why not use `@mzzsfy/dsh-stock-assistant`, which is already installed here? It is a UI-only
workbench: its `package.json` exports are `.`, `./client` and `./package.json`, it only
`inject`s `webServer` and `storageDomain`, and it registers HTTP routes — no `ctx.tools.register`,
so an agent cannot call it. The same free endpoint it uses is wired in here instead.

## How an order gets placed

```
lb_propose(role, pipeline, symbol, side, quantity, orderType, price, thesis, confidence, evidenceIds)
  → pipeline must belong to the role's pool, its whitelist and caps are checked first
  → ticket T000001, status proposed, 10 minutes valid, pipeline signed in
  → confidence is clamped to what the registered evidence supports
lb_review(ticketId)
  → static rules only: fields, limits, market whitelist, thesis injection scan
  → approved: HMAC-signed, 5 minutes valid, single use
lb_execute_ticket(ticketId, confirm?)   # confirm = the ticket nonce (live only)
  → signature + status + expiry + price drift + pipeline caps re-check
  → burn the ticket → submit
```

There is no `lb_place_order`. Without an approved ticket the executor refuses,
a ticket cannot be reused, edited after approval, or executed after its TTL, and
`maxPriceDriftPct` (default 5%) voids a ticket whose market moved away from the
proposal snapshot.

## Capital pools

The book is split into a short-term and a long-term pool. The ticket's `role`
(`short` / `long`) is the pool id, so nothing new appears in the proposal.

```
lb_performance(days)  → fills, win rate, realized P/L, open P/L per pool
lb_pools              → weights, budget, used, available, utilization per pool per currency
lb_allocate {shortWeight, longWeight, rationale, …}
                      → weights once per local day, ≤20 points per move, 5%–95%, must sum to 1
```

- Budgets are `equity(currency) × weight`; currencies are never added together.
- Used = position market value + resting order notional + approved-but-unexecuted
  tickets, so reviewing a ticket reserves its room.
- **Paper mode enforces the pool budget** (`POOL_BUDGET`); **live mode only shows
  it as advice** — the plugin cannot see the broker's real cash and positions, and
  a guess-based block would refuse valid trades. Live orders stay bounded by
  `maxOrderNotional`, the daily caps and the ticket.
- One symbol belongs to one pool; the other pool gets `POOL_CONFLICT` instead of
  splitting cost basis and P/L.
- Allocating only changes future proposals; existing positions never migrate.
- Directives are enforced at proposal time: a symbol outside `focus` gets
  `FOCUS_MISMATCH`, and `maxNewPositions` (open positions plus approved tickets)
  gets `MAX_POSITIONS`.

## Evidence and confidence

A self-reported confidence number is worth nothing, so the plugin caps it with the
strength of the registered evidence:

```
cap       = 0.50 + 0.45 × S      # S = evidence strength, 0…1
ceiling   = clamp(cap + calibration, 0.50, 0.95)
effective = min(claimed, ceiling)
```

- No evidence → `S = 0` → the cap is `0.50`, **below** the `minConfidence: 0.65`
  floor, so citing nothing cannot pass the gate (`CONFIDENCE_UNSUPPORTED`).
- Evidence ids are resolved before scoring: `lb_propose` refuses an id that was
  never registered (`EVIDENCE_NOT_FOUND`) instead of scoring it as zero.
- Evidence is symbol-scoped even when ids are given explicitly, so a ticket
  cannot cite another name's filings to lift its cap.
- A source's score is `tier × freshness`, where freshness halves every half-life:
  exchange filing 0.95 (30 days), company IR 0.90 (20 days), wire 0.80 (2 days),
  portal media 0.60 (1 day), social 0.35 (6 hours), model reasoning 0.30, unknown
  0.20. Link shorteners (`t.co`, `bit.ly`, …) count as unknown.
- Sources are deduplicated by site (`siteKey` merges `com.hk`, `co.uk`, …), the top
  three are weighted `[1, 0.6, 0.4]`, each extra independent site adds at most 3
  points (capped at 10), and bullish/bearish disagreement costs 20.
- `calibration`: with at least 5 settled forecasts, a hit rate ≥70% adds 3 points
  and <50% subtracts 5.
- `lb_forecast` writes predictions down; `lb_outlook` reports hit rate, Brier
  score and how many high-confidence calls were wrong.
- A forecast is priced from the market, never from the caller: `create` takes the
  base price from the CLI → OpenAPI → public feed chain, and `settle` uses that same
  chain. A `price` you pass in is only used when every source fails, and the output
  names the source it used, so a wrong call cannot be "settled" into a right one.
- A directional call that lands within ±0.1% of its base settles as `flat`: it is
  recorded, shown in `lb_outlook`, and excluded from hit rate and Brier instead of
  being scored as a loss.

The tiering is a heuristic over domain and date, not fact checking: a convincing
fake domain or a forged publish date gets past it. It stops "a forum post as
evidence", not deliberate fabrication.

### Whose research is it

Evidence and forecasts now carry an optional `pipelineId`, so two teams sharing one
account stop silently lending each other credibility:

- `lb_evidence add` / `lb_forecast create` take `pipeline="PL000001"`, or
  `crew="<token>"` to infer the pipeline from the crew's own pipeline. Leaving both
  out records the item as **account-level**, which is the default and still shared.
- A pipeline's confidence cap is computed from its own items **plus** account-level
  items only. Another pipeline's filing cannot raise your cap, and a scoped
  `list` does not even show it — the tool prints `归属：…` so you always know
  which bucket a line landed in, and the smoke tests pin the isolation.
- `lb_evidence list` / `lb_forecast list` accept the same `pipeline`/`crew` filters
  and print an `归属` column plus a library breakdown (account-level vs per pipeline).
- The trading panel's pipeline detail shows "这条线自己的功课": its own evidence
  count, the shared account-level pool, its settled forecasts, hit rate and Brier.
- The **calibration model is still fitted account-wide** (samples keep
  `pipelineId` for attribution only). Per-pipeline fits need ~20 settled samples
  each; below that they would learn nothing, so the shared model stays.

## Pipelines: money + a direction, with its own team

A pool is the top-level split (short vs long). A **pipeline** is a sub-budget inside a pool.
You give it only two things — **how much money** and **one sentence of direction**:

```
lb_pipeline action=create pool=short capital=200000 currency=HKD theme="港股半导体"
lb_crew     action=open pipeline=PL000005
```

Everything else is the pipeline's own decision, made by its team and **written back by a human**:
the asset class, the risk level, the market set (locked by the money's currency: HKD → HK,
USD → US, CNH → SH/SZ), the symbol whitelist, and the caps. Caps are derived from the money
so they can never exceed it: total = the money, single order = 25%, daily = 4 orders / 50%,
positions = 5. A pipeline starts with an **empty whitelist**, which refuses every order until
someone writes the symbols into it — in the panel (管线 → 详情 → 改白名单) or with a
human-confirmed `lb_pipeline action=update confirm="UPDATE"`. A crew token cannot do that: the
team may trade a line, never widen its own direction or caps.

| Field | Meaning |
| --- | --- |
| `capital` | `{amount, currency}` — the money this sleeve may use; `total cap ≤ amount` always |
| `direction.theme` | the one sentence you typed, e.g. 港股半导体 |
| `direction.kind` / `riskLevel` | the team's classification (`mixed` / `medium` until it says otherwise); shown, not enforced |
| `markets`, `currency` | derived from the money; a capital pipeline cannot switch currency or market |
| `symbols` | the whitelist. **This is the hard part of "direction"**: the plugin has no industry classifier, so a symbol outside this list is refused |
| `caps` | `maxNotional`, `maxOrderNotional`, `maxDailyOrders`, `maxDailyNotional`, `maxPositions` |
| `crewRequired` | set when the pipeline has a team; then every write must carry the crew token |

`lb_propose` requires `pipeline`, and every order is re-checked at execution
(`lb_execute_ticket`) because caps or the whitelist may have changed after review. Error codes
are specific on purpose: `DIRECTION_UNSET` (empty whitelist refuses everything),
`DIRECTION_BLOCKED` (symbol or market outside the sleeve), `CURRENCY_MISMATCH`,
`PIPELINE_ORDER_CAP`, `PIPELINE_BUDGET` (holdings + resting orders + approved tickets + this
order), `PIPELINE_DAILY`, `PIPELINE_MAX_POSITIONS`, `PIPELINE_CONFLICT` (one symbol cannot sit
in two pipelines). In **live** mode the book-based caps (total size, position count, cross-pipeline
conflict) are **not enforced** — the broker holds the shares and the plugin cannot attribute them
to a sleeve; the result says `enforced:false` instead of pretending. What still binds live orders:
the whitelist, single-order size, daily count/notional, pool directives, the ticket's one-shot
nonce and the broker's buying power (`BUYING_POWER`).

The pipeline is part of the signed ticket: an approved ticket cannot be re-pointed at another
pipeline before execution. Fills carry the pipeline id, so `lb_performance` splits P/L by
pipeline, per-pool caps stay enforced on top of pipeline caps, and the panel shows each sleeve.

### One pipeline, one agent team

`lb_crew action=open pipeline=...` creates the team and returns a prompt you can paste into a
subagent — that is how you run several pipelines in one conversation. The prompt carries a
random `crew="..."` token, and **the token resolves back to exactly one pipeline**: a team can
only touch its own line (`CREW_SCOPE`), and a pipeline whose team is open refuses orders without
the token (`CREW_REQUIRED`). The token is the **only** accepted credential: the crew id
(`CR000001`) shown in `lb_crew list` is public and buys nothing. The team cannot edit the
pipeline at all — whitelist, caps, kind, risk level, money, name, pool and currency are
human-gated (`confirm=UPDATE` / `confirm=CAPITAL`), and a request carrying a crew token is
refused with `CREW_SCOPE`. Rotating the token invalidates the old one immediately; **closing the
team does not turn the requirement off** — orders still need the token, and handing the line
back to the human is done in the panel by removing the team. A closed team keeps its slot until
`lb_crew action=remove` (needs the token plus `confirm=DELETE`); reopening a closed team mints a
fresh token, so a token leaked before it was closed never comes back to life. The cap is 12
teams — one per pipeline. The panel's 团队管理 view exposes the same operations.

Creating or changing a pipeline is human-gated: `update` needs `confirm=UPDATE`, `remove` needs
`confirm=DELETE`, `capital` needs `confirm=CAPITAL`, and each writes an audit line. Creating a
line with money is gated too, and the sum of enabled pipelines in a pool cannot exceed that
pool's budget (`POOL_QUOTA`). Deleting is refused with `CREW_ACTIVE` while an enabled team still
points at the pipeline, with `PIPELINE_IN_USE` while it still has positions, resting orders or
unexecuted tickets — the same guards apply to the `lb_pipeline action=remove` tool and to the
panel. Tightening a cap does **not** force-close existing positions; it does say out loud that
the line is over its budget and cannot buy until it is back under.

## Stops, rebalancing and backtests

`lb_guard` looks for positions that broke a stop, hit a target, or sat past `maxHoldDays`. The
`apply` action sells the whole position with a market order in the paper ledger only; in live
mode it refuses with `GUARD_LIVE`, because auto-closing is a broker-side feature (use conditional
orders there). `lb_rebalance` compares each pool's marked value with its weight and prints
TRIM/ADD rows; `apply` needs `confirm: "REBALANCE"` and only trims, in paper.

The plugin also runs that check on its own: a standing watchdog (`watchdog.enabled`, default
on, every `watchdog.intervalMs`) sweeps quotes for held and resting symbols, fills marketable
paper orders and closes paper positions that broke a stop or a target. Broker modes are
report-only. Because this runs unattended, the paper ledger also models how much of a day's
volume one order may take (`participationRate`) and whether a limit still needs the price to
cross it (`fillOnTouch`), and pool budgets are compared in one base currency (`fx`). The
trade-offs and the rejected alternatives are written up in
[docs/business-model.md](docs/business-model.md).

`lb_backtest` needs the CLI: it fetches forward-adjusted daily candles, replays a rule
(`ma` fast/slow, `rsi` buy/sell levels, `breakout` lookback), and returns return, buy-and-hold
return, max drawdown, win rate, commission paid and the last trades. Runs are appended to
`backtest.json` (newest 50 kept) so a rule change is auditable later.

## Trading panel

The bundle registers a client module (`client.js`, declared through `dsh.client`) that adds a
`main` page and a `sidebar.panellist` entry named 交易. It is a normal host-slot component:
host theme tokens, no iframe, no direct broker access.

What it shows is ordered by what you need first. A summary strip (cash, position value,
unrealised P&L, today's quota as a meter), then a one-line attention strip (pending tickets,
resting orders, guard triggers, remaining orders, enabled pipelines), then two columns: the left
one is **what is happening right now** (positions, resting orders, recent tickets), the right one
is **budget and pipelines** (pool split, a six-row pipeline list with usage meters and
**全部管线 →**, the daily caps, 90-day performance, the confidence model). A bottom row holds
guard triggers and drift against the target weights. The pipeline table that used to be squeezed
into a third-width card is now that compact list; the full table lives in 管线管理.
It refreshes every 15 seconds while visible; **自动刷新中 / 已暂停刷新** in the top bar pauses the
poll (useful when reading a long table), and the footer says which state it is in. When the daily
order or notional budget is used up (or above 80%) a banner says so instead of letting you hit a
rejection. Everything is keyboard-reachable in the sense that dialogs close on Esc.

### What each mode shows

The three modes used to render the same cards with different captions, which meant 长桥模拟 and
实盘 showed figures from the frozen local paper book — a flat 巡检 looked like "nothing to do"
when it really meant "this card is not measuring your account". The snapshot now carries a
`capabilities` block (`ledger`, `orders`, `cancel`, `limits`, `pools`, `guard`, `rebalance`,
`performance`, `confirmCode`, `shadowBook`) computed on the Host side, and the cards decide from
those flags instead of comparing mode strings:

- **插件模拟盘** — the local ledger is the account: cash, positions, resting orders, 90-day
  performance, 巡检 and drift all come from it, and every cap is enforced. The panel can cancel a
  resting order and close a position.
- **长桥模拟 / 实盘** — the account, positions, today's orders (`todayOrders`, including
  submissions that have no order id yet) come from the broker. The performance card shows FIFO
  P&L from **matchable available history**, not certified account realised P&L. Earlier fills seed the
  book when available; only exits, fills and fees in `perfWindowDays` (default 90) enter window totals.
  Earlier holdings may have unknown cost or direction when broker history is truncated; fees are separate. 巡检 recomputes stop-loss /
  take-profit from the broker's cost price and drops the hold-days rule (the broker does not report
  an open date). Drift is not shown: broker positions have no pool attribution, so the card says so
  instead of drawing a balanced book. Pools are advisory. Only orders this plugin submitted can be
  cancelled from the panel; broker-side manual orders are left to a human. In 实盘 a failed quote or
  order read keeps the last good numbers and prints their age, because an empty card reads as
  "no trades".
- Closing a 长桥模拟 position from the panel is refused with an explanation — that account is
  flattened in the Longbridge client or through an `lb_propose` sell ticket.

What it can change: **the mode, the pool split, pipelines and their teams** — create a pipeline
(direction + money only), inspect one, change its whitelist and tighten its caps, open/rotate/close
its agent team and copy the team brief, cancel a resting paper order, close a paper position, and
reweight the two pools / rewrite their standing directives in **设置** (same bounds as
`lb_allocate`: ≤20 points per move, one weight change per local day, rationale and a confidence
number required, the latter capped by registered evidence). It never places a new order. Switching to live opens a dialog that requires typing `LIVE`; the switch is refused with `LIVE_NOT_READY` when neither OpenAPI
credentials nor the CLI are available, and it is written to the audit log as `mode.switched`.
Orders are not placed from the panel on purpose — they stay behind
`lb_propose → lb_review → lb_execute_ticket`.

Below the title there are four views: **交易总览** (the dashboard above), **管线管理**,
**团队管理** and **设置**. The two management views are tables with one row per pipeline / per
signed team.

- 管线管理: **+ 新建管线** asks only for a one-line direction and an amount (+ pool/currency,
  optional name/note) — asset class, risk level, markets, symbol whitelist and caps are derived and
  later filled in by **you**, in the pipeline's detail view (the team proposes symbols, a human
  writes them). Each row shows realized P&L (`3 笔 · 1 平`) and has
  **查看** (money, used-vs-cap meters, symbol chips, holdings, resting orders, approved tickets,
  P&L summary, **every fill in that line's trade journal**, the strategy timeline, the team section,
  an inline cap editor `confirm=UPDATE`, a whitelist editor `confirm=UPDATE` — an empty whitelist
  freezes the line, and a symbol removed from it can only be sold — and an enable/disable switch),
  **停用/启用** and **删除**.
  Deleting needs typing `DELETE`; it is refused with `PIPELINE_IN_USE` while the pipeline still has
  positions, resting orders **or unexecuted approved tickets**, and with `CREW_ACTIVE` while it
  still has an enabled team. The pool
  of an existing pipeline cannot be changed from the panel — that would silently move money between
  sleeves.
- 交易总览: positions carry a **平仓** button (paper only, typed `CLOSE <symbol>` confirmation,
  market order for the whole position) and resting paper orders carry **撤单**. Live positions
  and orders come from the broker and are marked as such — the panel never shows the paper book
  as if it were the live one, and it cannot cancel or close a broker order (use the broker app or
  `lb_cancel_order`).
- 团队管理: one row per team (编号 / 名称 / 管线 / 角色 / 状态 / 战绩 / 更新时间) with **详情**,
  **看提示词**, **轮换凭证**, **关闭 / 重新打开** and **删除**. **详情** opens the team report: what
  the strategy changed over time (direction, whitelist, caps, money, note, plus team open/rotate/
  close events) and **擅长什么** — derived from that pipeline's fills: win rate, realized P&L vs
  commission, average holding days, best and worst symbols, best and worst single trade; with fewer
  than five closed trades it says the sample is thin instead of overclaiming. 删除 needs typing `DELETE` too; unlike 关闭 (which
  keeps the 12-team slot occupied and can be reopened with the same id, but gets a fresh token) a deleted team cannot be
  reopened and frees its slot. The inline **给管线开团队** form lets you pick a pipeline that has no
  team yet and returns its brief in a read-only box — copy that box into a subagent to start the
  team. Team credentials are never rendered in the tables; the brief is the only place they appear.
- 设置: **资金池分配** (one slider for the short-pool share, the long pool is the complement; the
  current split, today's used changes and the step limit are shown before you commit), **池指令**
  (note / focus / max new positions per pool, which are hard constraints at proposal time and are
  not limited by the once-a-day weight rule), and two read-only cards: **账户闸门** (today's order
  and notional quota, per-order cap, drift, confidence floor/target, stop/take-profit/hold days —
  these come from the plugin config and are deliberately not writable from a trading surface) and
  **管线上限** (each pipeline's daily order count, per-order and total caps with a jump to
  管线管理; per-pipeline caps are edited in that pipeline's detail view). Pool allocation is
  refused with the same codes as `lb_allocate` (`STEP_TOO_LARGE`, `DAILY_DECISION_LIMIT`,
  `RATIONALE_REQUIRED`, `CONFIDENCE_*`) and lands in the audit log as `pool.allocated` with
  `via: 'panel'`.

### Where the panel source lives

`client.js` is a generated file. The UI is written as small modules under `ui/` and glued together
by `scripts/build-ui.mjs` — no bundler and no new dependency, because the DSH client factory only
receives React and the artifact has to stay a single script.

```
ui/
  core/        constants, locale, formatters, hooks, the /api fetch wrapper
  components/  primitives (Card / Field / Table / Stat / Badge / Modal …), one file per dialog
  layout/      top bar, status banners, view tabs, footer
  views/       overview/ — one file per dashboard card, plus index.js for the layout
  pages/       TradePage (all state and requests), SettingsPage, PipelinesManage, CrewsManage
  styles/      base / cards / forms / dashboard / responsive, concatenated by components/styles.js
  entry.js     inject + apply, slot registration, the __testing exports
```

Every file calls `define('name', [deps], factory)`; the build resolves `need()` lazily, so a
section can be moved or deleted without touching the rest. To change a card: edit
`ui/views/overview/<card>.js`, adjust `ui/styles/`, then `npm run build:ui` (`npm test` rebuilds
first). `npm run check:ui` exits non-zero when `client.js` is stale, so a forgotten build cannot be
committed. A new card is one `define` block, one line in `views/overview/index.js`, and a data
line in `pages/TradePage.js` only if it needs a value nobody passes yet.

The panel talks to three Host routes under `/api/longbridge-trader` (`snapshot`, `mode`,
`action`); pipeline writes go through `action` as `pipeline-create` / `pipeline-update` /
`pipeline-toggle` / `pipeline-remove` / `pipeline-detail`, pool writes as `pool-allocate`, and team
writes as `crew-open` /
`crew-prompt` / `crew-rotate` / `crew-close` / `crew-remove` / `crew-detail`. Because a plugin route shadows the Host's own `/api` responder, every handler first
asks `connection.requestRejection()`, and writes additionally require an Origin↔Host match and
`content-type: application/json` — that is the browser-side CSRF defence, not authentication.

Mode is persisted in `state.json` (`mode`) and read live by every tool; the config row's `mode`
is only the initial value. This avoids the plugin restart a config write would trigger, which
would void in-flight tickets.

## Shadow orders and the confidence model

In live mode the confidence floor is not a wall, it is a fork:

- A proposal at or above `minConfidence` follows the ticket flow and may become a real order.
- A proposal below it is not rejected. It gets `book: 'paper'` on the ticket, the ticket is
  signed with that book, and `lb_execute_ticket` can only fill it in the simulated ledger.
  Flipping the book after the review is caught as `TAMPERED`. Shadow fills do not consume the
  real daily order/notional caps (they cannot reach a broker) but they do count in
  `lb_performance`'s "shadow" book.

Every fill and every settled forecast is a **sample**: the evidence snapshot it was decided
on (tier + freshness + site + direction, at most six sources) plus whether it won. `lb_learn`
turns those samples into a model of the confidence formula — but only the knobs that twenty
outcomes can actually estimate: the cap span and the 2nd/3rd source weights. Tier base scores,
the independent-source bonus and the conflict penalty are judgements about source quality and
stay frozen; fitting seven tiers plus five scalars on twenty samples is curve-fitting noise.

Two kinds of sample are marked `weak` and never enter a fit:

- **no evidence snapshot** — `predictConfidence` is `min(claimed, cap)`, and an empty snapshot
  makes the cap the floor, so the sample cannot move any parameter however it is labelled.
- **caller-supplied settle price** — the forecast was graded at a number a human typed
  (`priceSource: "调用方提供"`), i.e. someone graded their own homework. The field is stored on
  the forecast record, and `lb_learn action=status` breaks the weak pile down by reason.

A forecast is also deduplicated: one open call per (symbol, direction) inside 24 hours. A
re-typed opinion is not a second piece of evidence, and it would otherwise outvote everything
else in the ledger.

Changing that model is deliberately slow:

| Step | What has to hold |
| --- | --- |
| `lb_learn action=evaluate` | ≥ 20 **strong** settled samples; the newest 30% is held out and must contain ≥ 8 |
| the candidate | fitted on the older 70% by coordinate descent over 3 knobs, then scored **only** on the holdout |
| the verdict | holdout Brier must drop by ≥ 0.005, and the parameters may drift at most L1 0.3 |
| `lb_learn action=apply` | re-runs the evaluation, refuses with `LEARNING_HOLD` if it no longer passes |
| `lb_learn action=revert` | restores the previous generation; every change is in the audit log and `learning.json` |

Samples accumulate from two sources: shadow/paper sells (they carry the confidence the
position was opened with) and settled `lb_forecast` entries. The model cannot invent
evidence: `predictConfidence` is always `min(claimed, capFromSnapshot)`, so a bad fit can only
lower the ceiling, never raise it above what the sources support.

In live mode the reads stay honest about which account they describe. With no OpenAPI
credentials, `lb_positions` shows the broker account through the logged-in CLI (read-only) plus
a separate "shadow holdings" table, and `lb_orders` shows the shadow fills instead of failing —
the credential error is reserved for actually placing a real order. A paper position that
contains at least one shadow fill is labelled as such, because the ledger keeps positions, not
two books per symbol.

## Restart safety

Tickets, the signing key, the daily order counters and the paper/live mode live in `state.json`. The key is sealed
with DPAPI (CurrentUser) on Windows; on a machine without it the file says `plain:` and
`lb_status` warns. A restart therefore does not clear the daily caps, and an approved ticket
still executes once after a restart — it does not become reusable.

## Tests and coverage

Three layers, all runnable one file at a time:

```
npm test                 # build the panel, then unit + contract + black-box suites
bash scripts/test-unit.sh   # white-box: one lib/ module per file
bash scripts/test-blackbox.sh  # black-box: real HTTP listener + tool contracts
bash scripts/coverage.sh    # run everything with V8 coverage, write coverage/coverage.md
```

Current numbers (`bash scripts/coverage.sh`, 171 files): **93.9% of 23,574 lines** (22,125 covered); **first-party 96.4%** of 22,617 lines (vendor SDK excluded). The gate requires every free `lib/` module ≥90%, external adapters ≥80%, and first-party ≥85% as a regression floor — currently green.
Most `lib/` modules are at 94%+ (the new extraction targets `rows`, `trade-plan`,
`limits-format` and `risk-reduction` are at 100%; `refusal` at 54.5% is the lowest). The
four modules that talk to the outside world are `vault` 82.4%, `sdk` 83.1%, `evidence`
84.6%, `tooling` 82.6%; `index.js` — the composition root with 100+ closures — is at
43.3%, which is why splitting it continues. `vendor/longbridge/index.js` (34.2%)
is third-party glue, not ours.

| Layer | Suites | Checks |
| --- | --- | --- |
| contract | `load` `exposure` `smoke` `gates` `render` `panel` `modes` `flow` `broker` `parity` `fuzz` `replay` | 24 · 6 · 16 · 61 · 5 · 6 · 13 · 20 · 6 · 4 · 1 · 2 |
| white-box | `test/unit/*.mjs` (112 files) | 1423 |
| black-box | `test/blackbox/*.mjs` (14 files) | 88 |

`docs/testing.md` explains what each suite guards, how coverage is measured (and why the
two-phase shell loop exists), and the traps in V8's nested coverage ranges.
`docs/architecture-review.md` is the module map plus the staged plan to break up `index.js`.
`docs/modules.md` is the generated inventory (lines, exports, fan-in/out).

## Install

Already installed in the `desktop` profile from this directory. To install it
elsewhere, `plugin_manager` with `install_bundle` and this directory as the
target — the bundle declares `dsh.bundle.patch`, so installing also mounts its
row. Replacing an installed package needs a restart to load fresh JavaScript.

## Configuration

Edit the row in the profile's `cordis.patch.yml` and restart:

| Key | Default | Meaning |
| --- | --- | --- |
| `mode` | `paper` | initial mode; the panel switch overrides it in `state.json` |
| `toolExposure` | `full` | which tools the host sees: `full`, `read-only` (seven read tools only) or `custom` (see `toolsets`). An unrecognized value falls back to `read-only` |
| `toolsets` | `{}` | with `toolExposure: custom`, a group is enabled only by an explicit `true`: `{ market: true, trade: false, config: false, intel: false, admin: false }` |
| `paperOnly` | `false` | refuse every broker submission and cancellation; `LONGBRIDGE_TRADER_PAPER_ONLY=1` turns it on too, and nothing turns it off at runtime |
| `maxOrderNotional` | `{ HKD: 100000, USD: 20000, CNH: 100000 }` | per-order notional ceiling per currency; a bare number applies to every currency |
| `maxDailyOrders` | `10` | orders per exchange trading day and per currency, paper and live alike |
| `maxDailyNotional` | `{ HKD: 300000, USD: 60000, CNH: 300000 }` | cumulative notional per exchange trading day, per currency |
| `allowedMarkets` | `[HK, US]` | other markets are refused before any call; the fee model and the backtest only know HK/US/CN, so a symbol outside those suffixes fails with `UNKNOWN_MARKET` instead of being charged a guessed schedule |
| `maxPriceDriftPct` | `0.05` | a ticket is voided when the price moved more than this |
| `maxQuoteAgeMs` | `120000` | a proposal or live execution refuses a quote older than this (`[QUOTE_STALE]` / `STALE_QUOTE`); paper tolerates delays |
| `credentialsFile` | `""` | JSON credential path; empty means `~/.longbridge/openapi.json` |
| `paperCredentialsFile` | `""` | optional second credential file for the Longbridge paper account; used only when a low-confidence live proposal is routed to 长桥模拟盘 |
| `auditFile` | `""` | JSONL log; empty means `~/.dsh/longbridge-trader/audit.jsonl` |
| `paperFile` | `""` | paper ledger; empty means `~/.dsh/longbridge-trader/paper.json` |
| `paperInitialCash` | `1000000` | starting HKD for a fresh paper ledger |
| `quoteTimeoutMs` | `15000` | a slow API call fails instead of hanging the turn |
| `poolsFile` | `""` | pool state; empty means `~/.dsh/longbridge-trader/pools.json` |
| `pipelinesFile` | `""` | pipeline list and decisions; empty means `~/.dsh/longbridge-trader/pipelines.json` |
| `crewsFile` | `""` | one agent team per pipeline (tokens live here); empty means `~/.dsh/longbridge-trader/crews.json` |
| `evidenceFile` | `""` | evidence registry; empty means `~/.dsh/longbridge-trader/evidence.json` |
| `forecastsFile` | `""` | forecast ledger; empty means `~/.dsh/longbridge-trader/forecasts.json` |
| `minConfidence` | `0.65` | proposals below this are refused; in live mode they become shadow orders instead. Evidence that supports nothing caps at `0.5`, below this floor |
| `targetConfidence` | `0.9` | the bar the model should aim for; not enforced, only reported |
| `publicQuotes` | `true` | read-only public quote fallback when credentials are missing |
| `useCli` | `true` | try the local Longbridge CLI before anything else |
| `cliPath` | `""` | pin the CLI binary instead of searching for it |
| `stateFile` | `""` | tickets, signing key and daily counters; empty means `~/.dsh/longbridge-trader/state.json` |
| `backtestFile` | `""` | backtest run log; empty means `~/.dsh/longbridge-trader/backtest.json` |
| `stopLossPct` | `-0.08` | `lb_guard` stop; `0` disables it |
| `takeProfitPct` | `0.2` | `lb_guard` target; `0` disables it |
| `maxHoldDays` | `0` | `lb_guard` time stop in days; `0` disables it |
| `minDriftPct` | `0.05` | `lb_rebalance` ignores smaller drift |
| `slippageBps` | `5` | paper fills are moved by this many basis points |
| `participationRate` | `0.05` | a single paper fill may take at most this share of the day's traded volume; `0` disables the cap |
| `fillOnTouch` | `false` | `false` means a paper limit order fills only when the price crosses it; `true` fills on touch (the old behaviour) |
| `fx` | `{ base: HKD }` | base currency and rates for pool budgets; a configured `rates` table replaces the built-in one entirely, and a missing rate blocks the allowance instead of guessing 1:1 |
| `watchdog` | `{ enabled: true, intervalMs: 60000, autoClose: true }` | the standing guard sweep; `autoClose` only closes positions in the local paper ledger, broker modes are report-only |
| `watchdog.protections` | all off | `stoplossGuard` (`lookbackHours`/`tradeLimit`/`stopMinutes`), `maxDrawdown` (`lookbackDays`/`limitPct`/`stopHours`), `cooldown` (`minutes`). Active locks refuse new openings (`[PROTECTION_ACTIVE]`) and never block closing |
| `reconcileUnknownThreshold` | `0` | in broker modes, new openings are refused while more than this many submitted intents remain unreported (`[RECONCILE_PENDING]`); closing and cancelling always pass |
| `brokerExposureGate` | `warn` | `warn` reports broker holdings plus working buy orders against the pool budget; `block` refuses new buy proposals whose own notional would push committed capital past it |
| `perfWindowDays` | `90` | window used by the panel performance block |
| `proposalTtlMs` | `600000` | how long a proposal stays executable |
| `approvalTtlMs` | `300000` | how long an approved ticket stays executable |
| `orderTtlMs` | `28800000` | a resting paper limit order expires after 8h |
| `allowShort` | `false` | enables paper shorts with `shortMarginRatio` (default 0.5) margin |
| `allowOffHoursOrders` | `false` | refuse orders while the market is closed (default); set true only for markets without sessions |
| `marketHolidays` | `{}` | per-market holiday dates, e.g. `{ HK: ['2026-12-25'] }` |
| `boardLots` | `{}` | lot table used when the quote carries no `lotSize`, e.g. `{ '700.HK': 100 }` |

### Tool exposure and paper-only

The tool surface is data (`lib/tool-catalog.js`), not prose: registration, the table above
and the schema snapshot all read it, and `scripts/gen-tool-docs.mjs --check` /
`test/unit/tool-schema.mjs` fail when they drift apart.

- `toolExposure: read-only` registers seven read tools only: `lb_status`, `lb_positions`,
  `lb_orders`, `lb_brief`, `lb_pools`, `lb_performance`, `lb_outlook`. `lb_quote` is **not**
  included: it can fill resting paper orders, so it is not read-only; `lb_backtest` writes a
  run record and is excluded for the same reason.
- `toolExposure: custom` registers the groups whose `toolsets` flag is exactly `true`.
- Hidden tools are not registered at all; the host answers "unknown tool" rather than a stub
  that pretends to exist. `lb_status` prints what is registered and warns on a bad value.
- `paperOnly` (or `LONGBRIDGE_TRADER_PAPER_ONLY=1`) makes `lb_execute_ticket` and
  `lb_cancel_order` refuse outside the local paper ledger with `[PAPER_ONLY]`. The ticket is
  not consumed by the refusal, so switching back to `paper` keeps it usable.
- Audit lines and tool errors pass through `lib/redact.js`: credential-named keys and
  `Bearer` / URL-token / JWT shapes are masked before they hit disk.

### Reconciliation and the exposure gate

Every snapshot reconciles the orders this plugin sent against the broker's own list, so an
order whose submission never came back is never mistaken for one that was cancelled:

- Joined by broker order id, or — when the broker has not assigned one yet — by the
  `lbt:<ticketId>` marker the plugin writes into `remark`. No other join works: the CLI does
  not echo a client request id, and order ids only exist after the venue acknowledges.
- A patch is written only when the order id, status or filled quantity actually changed, so a
  15-second refresh does not rewrite `state.json`.
- Intents younger than five minutes count as "too early", older ones as "not reported"
  (`unknown`); after three days they are dropped as stale instead of lingering forever.
- The panel shows the result on the broker orders card, and an unknown count is highlighted
  rather than logged silently.

Broker holdings cannot be attributed to a pool, so the exposure gate compares what the
broker account actually holds — at cost, plus working buy notional — against the pool budget
converted into that currency. `warn` (the default) reports it; `block` refuses new buy
proposals. Sells and already approved tickets are never blocked by it.
| `learningFile` | `""` | confidence-model state; empty means `~/.dsh/longbridge-trader/learning.json` |

## Credentials

Longbridge OpenAPI credentials are separate from the desktop app login. Get
App Key / App Secret / Access Token from the OpenAPI console, then either:

1. **Sealed (recommended).** Write `{"appKey":"…","appSecret":"…","accessToken":"…"}`
   to `%USERPROFILE%\.longbridge\openapi.json`, call `lb_vault_seal` with
   `confirm: "SEAL"`, and the plugin encrypts it with Windows DPAPI into
   `~/.dsh/longbridge-trader/vault.json`, renaming the plaintext to
   `openapi.json.sealed-<timestamp>`. Only the plugin process can decrypt it, and
   tools only ever report "configured".
2. **Plaintext.** Keep the JSON file as-is; every call reads it. Tools still never
   echo the values, but any process that can read the file can trade.

Resolution order: DPAPI vault, then the DSH credential record
`longbridge-trader/openapi`, then the file, then `LONGBRIDGE_APP_KEY` /
`LONGBRIDGE_APP_SECRET` / `LONGBRIDGE_ACCESS_TOKEN`.

The access token expires; replace it and re-seal when authenticated calls return
401. Treat the vault and the plaintext file as bearer credentials.

## Safety

- **Limits depend on the venue.** The state machine has three states:
  `PAPER` (local paper, every money/count cap enforced), `BROKER-PAPER`
  (Longbridge paper account, unlimited) and `LIVE` (real broker, every cap
  enforced). In `PAPER`, the panel's **刷新额度** button resets that day's
  order/notional and pipeline counters so testing can continue; it never touches
  `BROKER-PAPER` or live.
- **Broker paper is isolated from live.** `mode: broker-paper` (or the panel's
  “长桥模拟” switch) submits orders with the `lb_papertrading` token to the
  Longbridge paper account. It refuses a live token, and `live` refuses a paper
  token. Broker paper never writes `paper.json`, never consumes live counters, and
  its positions/orders come from the broker account; local-ledger tools
  (`lb_performance`, `lb_guard`, `lb_rebalance`, `lb_paper_reset`) refuse in that
  state instead of silently reading the wrong book.
- **No debug override.** Legacy `runMode` / `debug` keys are ignored; the three
  states above are the whole state machine.
- **Low-confidence live proposals become shadow tickets.** In `LIVE`, a proposal
  whose effective confidence is below the floor is not thrown away: it is signed
  with `book=broker-paper` and, after review, executes against the Longbridge
  paper account without a live confirmation code and without consuming live
  quotas. This needs a paper token in `paperCredentialsFile` (or the current
  credentials already being a paper token); otherwise the ticket falls back to
  the local paper ledger and says so explicitly. A shadow ticket can never
  become a live order: the book is inside the HMAC signature.
- Paper or broker-paper until a human edits `mode: live`; only that exact string
  enables real orders (a typo like `Live` stays on paper).
- Orders are capped three ways; refusals name the limit that fired. Notional caps
  are per currency (`maxOrderNotional: { HKD: 100000, USD: 20000 }`), and daily
  counters roll over on each market's exchange day, not at local midnight.
- Nothing fills while the market is closed. A market order sent then is refused
  with `MARKET_CLOSED` (unless `allowOffHoursOrders: true`); a limit order is
  allowed and simply rests until the open. Paper fills obey the same clock and
  the same order book rules, so an overnight limit order waits instead of
  filling on a stale quote.
- A live order needs an approved ticket plus the **one-time confirmation code
  minted into that ticket's signature**. The code is printed on the panel's
  “最近票据” card and nowhere else, so the person running the desk reads it to
  the model. It is single-use and expires with the ticket, which removes the old
  trap where a repeat of `BUY 700.HK 100` was rejected forever. Honest limit:
  the model has shell access to this machine, so the code is an out-of-band
  prompt, not a cryptographic proof that a human typed it.
- A live buy is checked against the broker's buying power (`BUYING_POWER`) as
  well as the notional cap, and quantity/price must match the board lot
  (`BAD_LOT`) and the tick table (`BAD_TICK`).
- A live order is refused when the audit file is not writable; a submit that
  times out reports “result unknown” and tells the model to check `lb_orders`
  instead of retrying.
- A quote without a valid last price never fills anything: market orders are
  refused (`NO_QUOTE`) and limit orders simply rest. Paper fills require a
  price greater than zero.
- A ticket is burned *before* a price-drift refusal, and if `state.json` cannot
  be written after burning, the execution is refused (`PERSIST_FAILED`) so a
  restart cannot replay the ticket inside its 5-minute window.
- `forecasts.json`, `evidence.json`, `pools.json`, `state.json`,
  `pipelines.json` and `crews.json` are written through a temp file + rename,
  so a crash cannot leave half a JSON document behind.
- Every ticket transition and order is one JSON line in the audit log; the
  ticket nonce and secrets are never written (the nonce is a signed field, not a secret).
- Nothing trades on a schedule.

## Paper-mode limitations

- Resting limit orders reserve cash (buys) for their lifetime and expire after
  `orderTtlMs` (default 8h); a buy that no longer has cash is skipped rather than
  silently held open forever. Shares are not reserved for resting sells.
- A standing watchdog (`watchdog.enabled`, default on) sweeps every
  `watchdog.intervalMs` even when the panel is closed: it refreshes quotes,
  fills marketable resting orders and closes positions that hit
  `stopLossPct`/`takeProfitPct`/`maxHoldDays` — in the local paper ledger only.
  In 长桥模拟盘 and live mode it only reports; cancelling and closing there is
  still your job in the Longbridge client.
- Rejected paper orders stay in the ledger as history; day counters (orders
  and notional, per pool and per pipeline) and the paper/live mode are persisted
  in `state.json`, so a restart does not reset today's quota.
- Fills are priced at last done moved by `slippageBps` (default 5) and charged
  the real fee table: HK stamp duty 0.1%, HKEX/SFC/AFRC levies and CCASS fees, US
  SEC and TAF fees. A fill is also capped at `participationRate` (default 5%) of
  the day's traded volume, so a large order is filled in slices instead of whole,
  and by default a limit order needs the price to cross it rather than merely
  touch it. Volume is counted per UTC day (an approximation of the exchange
  session) and shared by all resting orders on the same symbol. There is no
  spread or queue-position modelling and no FX conversion of P/L, so do not read
  paper performance as a live expectation.
- Corporate actions are not fetched automatically: register a split or dividend
  with `lb_corporate_action`, otherwise a 1:2 split looks like a -50% day and
  trips the stop-loss.
- Shorts are opt-in (`allowShort: true`) and use a flat 50% margin
  (`shortMarginRatio`); borrow fees and recall risk are not modelled.
- A settled forecast cannot be settled before its `dueAt`, and a target price
  must point the same way as the call (`up` above the base price, `down`
  below it).
- A corrupt `paper.json` is renamed to `paper.json.corrupt-<timestamp>`;
  `lb_status` reports it.
- The recent-order list used for duplicate detection is not persisted, so a
  restart forgets the last 60 seconds of fingerprints (the daily caps still hold).
  Confirm nonces live inside the signed tickets, so they survive a restart.
- A v1 `paper.json` is migrated on load: old orders and positions become
  `unassigned`, and their realized P/L lands in `realized.unassigned`.

- Costs are refused, not guessed: `lib/costs.js` only carries HK/US/CN
  schedules. A symbol with any other exchange suffix (`.T`, `.L`, …) fails with
  `UNKNOWN_MARKET` in the paper ledger and in `lb_backtest`; the previous build
  fell back to the Hong Kong table, which charged the wrong taxes and flattered
  every backtest of a non-HK name.

Nothing here is investment advice.

### v2 本地模拟组合与学习预览

在 Runtime 试点基础上增加受管团队共享额度、保守 Episode 核对、观察实验登记和只读批量预检。无经审批的组合政策时仅一个受管团队可激活。使用说明、迁移风险及仍待宿主验证的能力见 [第三阶段说明](docs/team-v2-portfolio-learning.md)。
