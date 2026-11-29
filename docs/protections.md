# Protections

Protections are a *proposal gate*, not a lock on the broker. They are evaluated from
`watchdog.protections` and written into `lib/protections.js`; the watchdog itself never
opens a position, so a protection can only refuse new risk — closing trades always pass
(`longbridge-trader/index.js`, the `!riskReducing` branch in `lb_propose`).

## Rules

| Rule | Default | What triggers it | What it blocks |
| --- | --- | --- | --- |
| `stoplossGuard` | off (`lookbackHours: 24`, `tradeLimit: 3`, `stopMinutes: 120`) | N stop-loss closes within the lookback window (a losing close counts) | new entries, then unlocks at the last stop + `stopMinutes` |
| `maxDrawdown` | off (`lookbackDays: 7`, `limitPct: 10`, `stopHours: 24`) | equity drawdown from the window peak ≥ `limitPct` | new entries for `stopHours` |
| `cooldown` | off (`minutes: 30`) | a realized close on the symbol (or `global`) | new entries on that symbol for `minutes` |

Rules stack: the later `until` wins. A lock is `{scope, code, reason, since, until}`;
scope is `global` or the uppercase symbol. While `until - 5min < now < until` the lock is
reported as `HALF_OPEN` and the refusal message says so — it is still a refusal; the
five-minute window only distinguishes "about to unlock" from "fresh lock".

## State and restarts

Active locks, `lastCloseAt` and the equity curve live in `paper.state.protections`
(`lib/state.js`). On load, expired or malformed locks are dropped with a `状态提示`
note, `lastCloseAt` in the future is discarded, and the curve keeps the last 500 points.
Clock is injected in tests; production uses `Date.now()`.

## Message contract

A refused proposal reads:

```
[PROTECTION_ACTIVE] STOPLOSS_GUARD（OPEN：最近 24 小时内有 3 笔止损，120 分钟后解锁）。
平仓不受影响。
```

`lb_status` shows enabled rules, current locks and unlock times. `uiSnapshot` exposes
`watchdog.protections = { config, active[] }`; the guard card renders the lock count.

## Comparison with freqtrade

freqtrade's protections use `stop_duration`, `lookback_period` (candles), `trade_limit`
and `unlock_at`; here windows are wall-clock (hours/days), `trade_limit` is a count of
closes, and `unlock_at` is represented by extending `until`. freqtrade applies
protections inside the strategy loop; this plugin applies them at proposal time because
it has no autonomous entry loop.

## Known limits

- No automatic flattening: `watchdog.autoClose` only applies to stop-loss/take-profit
  guards, never to protection locks.
- Equity sampling is hourly and only in paper mode; a drawdown that happens between
  samples is caught on the next sample.
- Equity is the paper book only. Broker-mode equity is not sampled, so drawdown
  protection is a paper-mode tool today (see `docs/parity.md`).
- A protection never blocks `lb_cancel_order` or a risk-reducing sell.
