# Security model

This bundle gives a model authority over a brokerage account, so the safety story is
layered: exposure limits, signed tickets, mode separation and an audit trail. Each layer
is a separate failure domain; none is a substitute for the others.

## Threat model

- **The model can be wrong or manipulated.** A thesis or a quote may contain injected
  text. Nothing in a tool argument can mint a confirmation, widen a limit, or switch the
  venue; those come from config or a human, and every call is re-checked server-side.
- **The local panel is trusted, the network is not.** `lib/server.js` requires JSON
  content-type, validates `Origin` against `Host`, runs authentication before routing,
  and is intended for loopback only. Do not expose the panel port to a network.
- **Search/quote content is data, not instructions.** Quotes and news are rendered and
  scored; they never select a tool, change a limit, or approve a ticket.
- **Credentials are secrets.** They live in the DPAPI vault (`lb_vault_seal`) or in a
  plaintext file the user controls. `lib/redact.js` masks Bearer values, JWT-shaped
  tokens, `app_key`/`access_token` query params and sensitive object keys before they
  reach audit lines or tool errors.

## Modes and limits

| Mode | Broker endpoints | Limits |
| --- | --- | --- |
| `paper` | none | local caps, all enforced |
| `broker-paper` | simulated account | caps skipped (broker is the source of truth), code/symbol/lot/price/session/ticket checks stay |
| `live` | real account | every cap enforced; low-confidence proposals become shadow paper orders |

`paperOnly` (config or `LONGBRIDGE_TRADER_PAPER_ONLY=1`) refuses `lb_execute_ticket` and
`lb_cancel_order` in any non-paper mode with `[PAPER_ONLY]`. The environment variable can
only turn it on, never off. `toolExposure` and `toolsets` reduce the registered surface
(`full`, `read-only`, `custom`); a hidden tool is not registered at all.
With explicit `paperOnly: true`, `allowBrokerPaperReadOnly: true` can additionally expose the
broker paper account in the authenticated panel. This requires a separate `lb_papertrading`
credential (never a live/CLI credential), does not enable any broker submission or cancellation,
and leaves `live` locked. The plugin still starts in local `paper`.

## Tickets and confirmations

1. `lb_propose` snapshots the quote and computes a fingerprint; it never contacts the
   broker.
2. `lb_review` runs static checks and signs `{id, snapshotHash, limits, expiresAt}` with
   an in-memory HMAC key; the ticket carries `approvalDigest`.
3. `lb_execute_ticket` verifies the signature, expiry, one-shot nonce, approval digest and
   current mode/snapshot drift before submitting. Live non-plugin orders require a human
   confirmation; `CANCEL_ANY` is rejected for model callers.
4. Restart drops the signing key, so unexecuted tickets die with the process.

## Audit

`audit()` is event-shaped (`proposal.created`, `ticket.unconfirmed`, `protection.open`,
…); `lib/audit.js` adds a call-shaped ledger (`<auditFile>.calls`, 500-row ring, 2 MB
rotation) with tool name, code, duration and slow flag. `lb_status` prints counters and
the last calls; the guard card shows the error count. Raw payloads are redacted before
either sink.

## Known gaps

- Broker-mode reconcile and snapshot branches cannot be exercised offline without
  credentials; they are covered statically (`docs/parity.md`).
- The public feed is unauthenticated and delayed; it is a fallback for quotes only.
- `lb_backtest` and `lb_learn` are local computations and never submit orders.
