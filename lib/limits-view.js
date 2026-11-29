/** The limits card: numeric HKD headlines plus the authoritative per-currency
 *  tables. The headline is presentation only (HKD bucket); enforcement reads
 *  `settings` directly, so this factory never changes a decision. */
export function limitsView({
  settings,
  limitFor,
  dailyCount,
  dailyNotionalToday,
  dailyUsage,
}) {
  return {
    maxOrderNotional: limitFor(settings.maxOrderNotional, 'HKD'),
    maxOrderNotionalByCurrency: settings.maxOrderNotional,
    maxDailyOrders: settings.maxDailyOrders,
    dailyOrders: dailyCount('HKD'),
    maxDailyNotional: limitFor(settings.maxDailyNotional, 'HKD'),
    maxDailyNotionalByCurrency: settings.maxDailyNotional,
    dailyNotional: dailyNotionalToday('HKD'),
    dailyByCurrency: dailyUsage(),
    allowShort: Boolean(settings.allowShort),
    slippageBps: settings.slippageBps,
    allowOffHoursOrders: Boolean(settings.allowOffHoursOrders),
    maxPriceDriftPct: settings.maxPriceDriftPct,
    minConfidence: settings.minConfidence,
    targetConfidence: settings.targetConfidence,
    stopLossPct: settings.stopLossPct,
    takeProfitPct: settings.takeProfitPct,
    maxHoldDays: settings.maxHoldDays,
  }
}
