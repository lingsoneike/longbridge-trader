# Parity: paper, broker-paper and live

The same proposal → review → execute pipeline runs everywhere, but the three venues
observe the world differently. This file is the contract: every "known difference" below
points at the code or test that owns it.

| Dimension | Local paper | Broker paper (`broker-paper`) | Live |
| --- | --- | --- | --- |
| Price source | CLI / OpenAPI / public feed, same `optionalQuotes` path | Same | Same |
| Fill model | `lib/paper.js` limit/volume participation model | Broker's simulated matching | Broker's exchange |
| Fees | `estimateFees()` in `lib/costs.js` | Broker-reported (panel shows broker fills) | Broker-reported |
| FX / base-currency view | `lib/fx.js` | Same snapshot math over broker positions | Same |
| Board lot | `boardLot()` from quote or `boardLots` config | Same validation, broker may also reject | Same validation, broker may also reject |
| Price limits / session | CLI/OpenAPI quote + `lib/market.js` session check | Same | Same |
| T+1 / availability | `available` tracked in ledger | Broker `availableQuantity` | Broker `availableQuantity` |
| Corporate actions | `lb_corporate_action` adjusts the ledger | Must be registered by hand, same call | Broker handles; do not register |
| Reconciliation | `lib/reconcile.js` over local intents | Same, over broker order rows | Same, over broker order rows |
| Timezone / trading day | `tradingDayKey()` per market | Same | Same |
| Cancel semantics | `paper.cancel()` removes a resting order | Broker cancel request, result confirmed by `lb_orders` | Broker cancel request |
| Fill confirmation | Deterministic on sweep/mark | Eventually consistent; `[BROKER_UNCONFIRMED]` until seen | Same |

## Known differences

1. **Matching quality.** The paper fill model never queues behind other participants; it
   can fill a limit order that a real book would not. Tests live in
   `test/unit/paper.mjs`, the model in `lib/paper.js`.
2. **Fees and slippage.** Paper uses `lib/costs.js`; broker/live P&L uses broker fills
   (`lib/broker-perf.js`), so a paper backtest is not a fee-exact live forecast.
3. **Reconciliation reach.** Broker modes only reconcile intents this plugin submitted
   (`lib/live-journal.js`); a manually placed broker order is not adopted. Offline this
   branch is static-only: entering `broker-paper` needs credentials
   (`test/blackbox/_env.mjs` refuses to boot without them).
4. **Position cost basis.** Broker positions carry `costPrice`; paper carries `avgCost`
   updated by fills and corporate actions. The panel labels broker realized P&L as
   "可配对成交盈亏" because opening lots before the visible history are unknown.
5. **Stop-loss execution.** In paper the watchdog can close (`placePaper`); in broker
   modes it only reports (`lib/broker-guard.js`, `docs/architecture-review.md`).
6. **Corporate actions.** Paper needs `lb_corporate_action`; live does not, and calling it
   against a live-held symbol would corrupt the shadow ledger.
7. **Cancel result shape.** Paper returns the ledger's own status immediately; broker
   cancel is a request whose effect must be read back (`lb_orders`).
8. **Guard "hold days".** Broker positions have no `openedAt`, so the hold-days trigger is
   disabled there (`brokerGuardRows` sets `maxHoldDays: 0`).

## Tests that pin the contract

- `test/unit/paper.mjs` — fill/volume/cash/fee semantics.
- `test/unit/reconcile.mjs` — intent timestamps, never dropping what it cannot date.
- `test/unit/broker-perf.mjs` — FIFO over available history, not the window.
- `test/unit/exposure.mjs` — prospective notional and budget verdicts.
- `test/modes.mjs`, `test/blackbox/venue.mjs` — venue-specific counters and rows.

Anything not listed here is either identical across venues or unverified; do not assume
parity because a code path is shared.
