/** Snapshot FX block: the configured base/rates plus the last equity
 *  conversion. `fxTotal` is null when no paper equity was valued, so the
 *  derived fields must stay null/empty instead of inventing zeros. */
export function fxView(fx, fxTotal, describeFx) {
  return {
    base: fx.base,
    source: fx.source,
    rates: fx.rates,
    total: fxTotal ? fxTotal.total : null,
    byCurrency: fxTotal ? fxTotal.byCurrency : {},
    missing: fxTotal ? fxTotal.missing : [],
    label: describeFx(fx),
  }
}
