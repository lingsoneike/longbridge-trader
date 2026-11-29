# Release notes template

Copy this file for a release, fill every section, delete what does not apply. A release
that only says "bug fixes" teaches users nothing about which behavior changed.

## Version and date

`0.13.0` — YYYY-MM-DD

## Behavior changes

- What a caller will notice: refusal codes, changed defaults, new required parameters.
- Anything that used to pass silently and now refuses (or the reverse).

## Migration steps

1. Config keys added or renamed (`toolExposure`, `toolsets`, `paperOnly`,
   `reconcileUnknownThreshold`, `watchdog.protections`).
2. State/schema changes: `paper.json` v3 additions, ticket format, dropped tickets.
3. Commands to run: `npm run update:schema`, `node scripts/build-ui.mjs`.

## New or changed error codes

| Code | Meaning | What to do |
| --- | --- | --- |
| `TICKET_DIGEST_MISMATCH` | ticket content changed after review | re-propose |
| `BROKER_UNCONFIRMED` | submission timed out, outcome unknown | check `lb_orders` by remark, do not resubmit |
| `RECONCILE_PENDING` | unresolved live intents block new openings | run reconcile, then retry |
| `PROTECTION_ACTIVE` | a protection lock refuses new risk | wait for `until`, closing still allowed |
| `CASH_MISMATCH` | paper cash disagrees with fills | stop trading that currency, inspect the ledger |

## Verification

- White-box: `npm run test:unit` — N files, N checks.
- Contract + black box: `npm test` — N checks.
- Docs/schema: `npm run check:docs`, `npm run check:schema`.
- Not verified in this release: broker/live network paths (credentials required).

## Known issues

- Link every open issue or the relevant `docs/parity.md` row.
