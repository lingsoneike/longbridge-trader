# Changelog

Defect history stays in `FIXES.md`; this file records behavior and surface changes.

## 0.13.0 — unreleased

### 风控与观测（第五轮）

- 保护锁按场地（local / broker）隔离，`lastCloseAt` 与权益曲线同样分场地。
- 新增 `lib/order-truth.js`：撤单按成交明细返回 `{filled, remaining}`，只释放未成交额度。
- 预测结算冻结 `basisAt` 与 `evidenceProfile`；到期 24 小时后结算标 `late` 且降为弱样本。
- 留出集按 `sampleKey` 持久化消耗，耗尽返回 `HOLDOUT_EXHAUSTED`。
- `lb_observe` 支持 `format: 'json'` 信封与 `seq` 游标；审计记录带单调序号。
- 对账 runner 版本化 gate：`lib/reconcile-gate.js`，watchdog / 启动 / 未知提交后触发。
- `lb_outlook` 增加 `eligible / eligibleHitRate`，Brier 与 delta 只统计可定价样本。

### Added

- **Tool catalog and exposure.** 24 tools carry `{group, risk, mutating}` metadata;
  `toolExposure = full | read-only | custom` plus `toolsets` decide what is registered.
  `paperOnly` (or `LONGBRIDGE_TRADER_PAPER_ONLY=1`) refuses broker submission and
  cancellation from any non-paper mode. `lb_status` reports both.
- **Response shaping.** `lb_positions`, `lb_orders` and `lb_quote` accept `fields`;
  `lb_brief` accepts `detail`; every tool output is byte-capped at 24 000 bytes.
- **Audit ledger.** `<auditFile>.calls` records one line per tool call (tool, code,
  duration, slow flag) with a 500-row in-memory ring; `lb_status` and the guard card read
  it. Sensitive values are redacted before both audit sinks.
- **Ticket state machine.** `proposed → approved → used/unconfirmed/expired/revoked/
  tampered` with `state` + `allowedNextActions` in proposal/review responses, HMAC
  `approvalDigest` binding review to the snapshot (`[TICKET_DIGEST_MISMATCH]`), and
  `unconfirmed` for timeouts (`[BROKER_UNCONFIRMED]`).
- **Idempotent proposals.** `lb_propose` accepts `clientRequestId`; a replay returns the
  original ticket, a changed payload on the same key is `[IDEMPOTENCY_MISMATCH]`.
- **Startup reconciliation gate.** Broker modes refuse new openings until one reconcile
  ran (`[RECONCILE_PENDING]`); closing and cancelling are always allowed.
- **Protections.** `watchdog.protections` adds stop-loss guard, drawdown guard and
  cooldown with persistence, half-open reporting, audit events and a proposal gate
  (`[PROTECTION_ACTIVE]`). Quote freshness is checked at proposal time
  (`[QUOTE_STALE]`).
- **Cash reconciliation.** `lb_status` recomputes paper cash from fills and reports
  `[CASH_MISMATCH]` when it differs from the ledger.

### Changed

- Tool results are truncated with a hint instead of flooding the context.
- `lb_quote` may fill local resting orders; README and tool descriptions say so.
- Blocking exposure checks include the proposed buy's own notional.
- Closing trades bypass pipeline focus and the open-position cap; duplicate proposals are
  refused while an identical ticket is pending.

### Documentation

- New: `docs/token.md`, `docs/parity.md`, `docs/protections.md`, `docs/security.md`,
  `docs/release.md`, `docs/roadmap.md`.
- Tool table in README is generated from the catalog (`npm run check:docs`).

### Tests (offline)

- White box: 46 files, see `docs/testing.md` for exact counts.
- Contract/black box: `test/load.mjs`, `test/exposure.mjs`, `test/smoke.mjs`,
  `test/gates.mjs`, `test/render.mjs`, `test/panel.mjs`, `test/modes.mjs`,
  `test/blackbox/*`.
- Not verified here: broker-paper/live network paths (require credentials).
