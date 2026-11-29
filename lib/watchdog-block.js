/**
 * The `watchdog` section of the panel snapshot.
 *
 * The old code read the module-level watchdog state and the settings object
 * directly inside `uiSnapshot`. The factory injects both plus the formatters, so
 * the block can be tested for each scheduling state without booting the plugin.
 */

const iso = (value) => (value ? new Date(value).toISOString() : null)

/**
 * @param {object} deps
 * @param {object} deps.settings
 * @param {(state:object)=>string} deps.describeScheduler
 * @param {(config:object)=>string} deps.describeWatchdog
 * @param {(config:object, active:Array)=>object} deps.protectionBlock
 * @param {()=>{active:Array}} deps.protectionSnapshot
 * @param {()=>object} deps.auditSummary
 * @param {(value:number|string|Date|null)=>string|null} [deps.toIso]
 */
export function createWatchdogBlock({
  settings,
  describeScheduler,
  describeWatchdog,
  protectionBlock,
  protectionSnapshot,
  auditSummary,
  toIso = iso,
}) {
  return function watchdogBlock(state = {}) {
    return {
      enabled: settings.watchdog.enabled,
      intervalMs: settings.watchdog.intervalMs,
      autoClose: settings.watchdog.autoClose,
      running: state.running,
      lastRunAt: toIso(state.lastRunAt),
      lastError: state.lastError,
      lastTriggers: state.lastTriggers,
      lastFilled: state.lastFilled,
      totalRuns: state.totalRuns,
      failures: state.failures,
      circuit: state.circuit,
      nextAt: toIso(state.nextAt),
      currentIntervalMs: state.intervalMs,
      scheduler: describeScheduler(state),
      label: describeWatchdog(settings.watchdog),
      protections: protectionBlock(settings.watchdog.protections, protectionSnapshot().active),
      audit: auditSummary(),
    }
  }
}
