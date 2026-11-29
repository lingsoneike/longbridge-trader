// The trading state machine.
//
// Three reachable states, deliberately small:
//
//   PAPER         local paper ledger, every money/count limit enforced
//   BROKER_PAPER  Longbridge paper account, no money/count limits
//   LIVE          real broker, every risk limit enforced
//
// Keeping the capability flags here (instead of scattering `mode === 'live'`
// checks) is what makes "the limits depend on the venue" a property of the
// state rather than a rule each call site has to remember.

import { capabilitiesFor } from './capabilities.js'

export const STATE = Object.freeze({
  PAPER: 'paper',
  BROKER_PAPER: 'broker-paper',
  LIVE: 'live',
})

const TABLE = Object.freeze({
  [STATE.PAPER]: Object.freeze({
    id: STATE.PAPER,
    mode: 'paper',
    label: '插件模拟盘',
    live: false,
    broker: false,
    // Derived, not duplicated: the panel reads the same table (lib/capabilities.js).
    limits: capabilitiesFor(STATE.PAPER).limits,
    canTrade: true,
  }),
  [STATE.BROKER_PAPER]: Object.freeze({
    id: STATE.BROKER_PAPER,
    mode: 'broker-paper',
    label: '长桥模拟盘',
    live: false,
    broker: true,
    limits: capabilitiesFor(STATE.BROKER_PAPER).limits,
    canTrade: true,
  }),
  [STATE.LIVE]: Object.freeze({
    id: STATE.LIVE,
    mode: 'live',
    label: '实盘',
    live: true,
    broker: true,
    limits: capabilitiesFor(STATE.LIVE).limits,
    canTrade: true,
  }),
})

/** Resolve the effective state from the runtime mode. */
export function modeState(mode) {
  if (mode === 'live') return TABLE[STATE.LIVE]
  if (mode === 'broker-paper') return TABLE[STATE.BROKER_PAPER]
  return TABLE[STATE.PAPER]
}

/** Is this mode backed by the broker (paper or real)? */
export function isBrokerMode(state) {
  return state.broker === true
}

/** Can this state switch to `next` (paper|broker-paper|live) without a restart? */
export function canSwitch(state, next) {
  if (next !== 'paper' && next !== 'broker-paper' && next !== 'live') {
    return { ok: false, code: 'BAD_MODE', message: 'mode 只能是 paper、broker-paper 或 live。' }
  }
  return { ok: true }
}

/**
 * Transition to a runtime mode. Returns the next state, or a refusal with a
 * stable code. A no-op transition is a success with `changed:false`.
 */
export function transition(state, next) {
  const allowed = canSwitch(state, next)
  if (!allowed.ok) return allowed
  return { ok: true, changed: state.mode !== next, state: modeState(next) }
}

/** True only for LIVE: both paper states are intentionally unrestricted. */
export function limitsEnforced(state) {
  return state.limits === true
}

export const MODE_STATES = TABLE
