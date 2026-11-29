// Turn a broker order detail (or a partial one) into the fill numbers the
// pipeline caps use. `statusName` is injected so this module needs no SDK.
export function liveFillSummary(detail, statusName = () => 'Submitted') {
  const status = detail?.status === null || detail?.status === undefined
    ? 'Submitted'
    : statusName(detail.status)
  const filled = Number(detail?.executedQuantity ?? detail?.filledQuantity ?? 0)
  const avg = Number(detail?.executedPrice ?? detail?.avgPrice ?? 0)
  return { status, statusCode: detail?.status ?? null, filled, avgPrice: Number.isFinite(avg) && avg > 0 ? avg : null }
}
