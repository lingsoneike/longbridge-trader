import { createWatchdogBlock } from '../../lib/watchdog-block.js'
import { suite } from './_harness.mjs'

const s = suite('watchdog-block')

const settings = {
  watchdog: {
    enabled: true,
    intervalMs: 15_000,
    autoClose: false,
    protections: { cooldown: { enabled: true } },
  },
}

function make(overrides = {}) {
  return createWatchdogBlock({
    settings,
    describeScheduler: (state) => `每 ${(state.intervalMs ?? settings.watchdog.intervalMs) / 1000} 秒`,
    describeWatchdog: (config) => (config.enabled ? '常驻巡检已开启' : '常驻巡检关闭'),
    protectionBlock: (config, active) => ({ config, active }),
    protectionSnapshot: () => ({ active: [{ scope: 'global', code: 'COOLDOWN' }] }),
    auditSummary: () => ({ calls: 3, errors: 0 }),
    ...overrides,
  })
}

s.test('maps the scheduling state and both ISO timestamps', () => {
  const block = make()({
    running: true,
    lastRunAt: Date.parse('2026-11-29T12:00:00Z'),
    nextAt: Date.parse('2026-11-29T12:00:15Z'),
    lastError: null,
    lastTriggers: 1,
    lastFilled: 2,
    totalRuns: 7,
    failures: 0,
    circuit: 'closed',
    intervalMs: 30_000,
  })
  if (block.lastRunAt !== '2026-11-29T12:00:00.000Z') throw new Error(`lastRunAt ${block.lastRunAt}`)
  if (block.nextAt !== '2026-11-29T12:00:15.000Z') throw new Error(`nextAt ${block.nextAt}`)
  if (block.currentIntervalMs !== 30_000) throw new Error('currentIntervalMs should follow state')
  if (block.intervalMs !== 15_000) throw new Error('configured interval should stay')
  if (block.totalRuns !== 7 || block.lastTriggers !== 1) throw new Error('counters mismatch')
})

s.test('null timestamps stay null instead of epoch ISO strings', () => {
  const block = make()({ running: false, lastRunAt: null, nextAt: 0 })
  if (block.lastRunAt !== null) throw new Error('lastRunAt should be null')
  if (block.nextAt !== null) throw new Error('nextAt should be null')
})

s.test('protection and audit blocks come from the injected providers', () => {
  const block = make()({ running: true })
  if (block.protections.active[0].code !== 'COOLDOWN') throw new Error('protection block missing')
  if (block.audit.calls !== 3) throw new Error('audit summary missing')
  if (block.label !== '常驻巡检已开启') throw new Error('label mismatch')
})

s.test('default state produces a well-formed block', () => {
  const block = make()()
  if (block.enabled !== true || block.autoClose !== false) throw new Error('settings not read')
  if (block.scheduler !== '每 15 秒') throw new Error(`scheduler ${block.scheduler}`)
  if (block.running !== undefined) throw new Error('running should come from state')
})

await s.run()
