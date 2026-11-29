import { DEFAULT_CAPS, capitalText, capsText, describeDirection } from './pipelines.js'
import { POOL_LABEL } from './pools.js'

/**
 * Everything the management table needs about one pipeline, as data only.
 *
 * The composition root measures `exposure`, `daily` and ledger `stats` first and
 * passes them in: this function does no I/O and reads no global state, so the
 * panel contract can be tested without booting the plugin.
 */
export function pipelineView({ pipeline, exposure, daily, crew = null, stats }) {
  const caps = { ...DEFAULT_CAPS, ...(pipeline.caps || {}) }
  return {
    id: pipeline.id,
    name: pipeline.name,
    pool: pipeline.pool,
    poolLabel: POOL_LABEL[pipeline.pool] || pipeline.pool,
    direction: describeDirection(pipeline.direction),
    theme: pipeline.direction?.theme || '',
    kind: pipeline.direction?.kind || 'mixed',
    riskLevel: pipeline.direction?.riskLevel || 'medium',
    currency: pipeline.currency,
    markets: pipeline.markets || [],
    capital: pipeline.capital || null,
    capitalText: pipeline.capital ? capitalText(pipeline.capital) : '',
    symbols: pipeline.symbols || [],
    crewRequired: Boolean(pipeline.crewRequired),
    crew: crew
      ? { id: crew.id, name: crew.name, enabled: crew.enabled !== false, updatedAt: crew.updatedAt || null }
      : null,
    caps,
    capsText: capsText(pipeline.caps),
    enabled: pipeline.enabled !== false,
    note: pipeline.note || '',
    createdAt: pipeline.createdAt || null,
    updatedAt: pipeline.updatedAt || null,
    exposure: {
      marketValue: exposure.marketValue,
      quantity: exposure.quantity,
      restingNotional: exposure.restingNotional,
      restingCount: exposure.restingCount,
    },
    daily: { count: daily.count || 0, notional: daily.notional || 0 },
    stats,
  }
}
