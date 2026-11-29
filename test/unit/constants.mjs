// White-box checks for lib/constants.js — the two confidence numbers every
// order gate and evidence score is calibrated against. These are tiny but
// load-bearing: the floor and the target are reused by config.js and
// evidence.js, so pinning the exact values and the clamps keeps a refactor from
// quietly loosening the entry bar.
import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { MIN_CONFIDENCE, TARGET_CONFIDENCE } from '../../lib/constants.js'
import { normalizeConfig } from '../../lib/config.js'
import {
  MIN_CONFIDENCE as EVIDENCE_MIN,
  TARGET_CONFIDENCE as EVIDENCE_TARGET,
  resolveConfidence,
} from '../../lib/evidence.js'

const s = suite('constants')

s.test('the confidence constants are the documented numbers', () => {
  assert.equal(MIN_CONFIDENCE, 0.65)
  assert.equal(TARGET_CONFIDENCE, 0.9)
  assert.equal(typeof MIN_CONFIDENCE, 'number')
  assert.equal(typeof TARGET_CONFIDENCE, 'number')
  // Both are probabilities, and the target must sit strictly above the floor.
  assert.ok(MIN_CONFIDENCE > 0 && MIN_CONFIDENCE < 1)
  assert.ok(TARGET_CONFIDENCE > 0 && TARGET_CONFIDENCE <= 1)
  assert.ok(MIN_CONFIDENCE < TARGET_CONFIDENCE)
})

s.test('normalizeConfig defaults min/target confidence to the constants', () => {
  for (const input of [undefined, null, {}]) {
    const config = normalizeConfig(input)
    assert.equal(config.minConfidence, MIN_CONFIDENCE)
    assert.equal(config.targetConfidence, TARGET_CONFIDENCE)
  }
})

s.test('explicit confidence settings replace the defaults', () => {
  const config = normalizeConfig({ minConfidence: 0.7, targetConfidence: 0.95 })
  assert.equal(config.minConfidence, 0.7)
  assert.equal(config.targetConfidence, 0.95)
  // Numeric strings are accepted by clampNumber.
  assert.equal(normalizeConfig({ minConfidence: '0.8' }).minConfidence, 0.8)
})

s.test('confidence settings are clamped to 0.01..1 rather than trusted blindly', () => {
  // Below/above the range clamps to the bound, it does not fall back silently.
  assert.equal(normalizeConfig({ minConfidence: 0 }).minConfidence, 0.01)
  assert.equal(normalizeConfig({ minConfidence: -3 }).minConfidence, 0.01)
  assert.equal(normalizeConfig({ minConfidence: 2 }).minConfidence, 1)
  assert.equal(normalizeConfig({ targetConfidence: 99 }).targetConfidence, 1)
  // Unusable values fall back to the constant, not to a looser number.
  for (const bad of [NaN, 'abc', '', null, false, Infinity]) {
    assert.equal(normalizeConfig({ minConfidence: bad }).minConfidence, MIN_CONFIDENCE, String(bad))
    assert.equal(normalizeConfig({ targetConfidence: bad }).targetConfidence, TARGET_CONFIDENCE, String(bad))
  }
})

s.test('evidence.js re-exports the same constants (one source of truth)', () => {
  assert.equal(EVIDENCE_MIN, MIN_CONFIDENCE)
  assert.equal(EVIDENCE_TARGET, TARGET_CONFIDENCE)
})

s.test('the evidence resolver treats MIN_CONFIDENCE as its default floor', () => {
  // 1 below the floor is a hard refusal, not a silent clamp upward.
  const low = resolveConfidence(0.64, { cap: 0.9 })
  assert.equal(low.ok, false)
  assert.equal(low.code, 'CONFIDENCE_TOO_LOW')
  assert.equal(low.floor, MIN_CONFIDENCE)
  // Exactly at the floor passes (when the evidence cap allows it).
  const atFloor = resolveConfidence(MIN_CONFIDENCE, { cap: 0.9 })
  assert.equal(atFloor.ok, true)
  assert.equal(atFloor.effective, MIN_CONFIDENCE)
  // The floor is a default, so an explicit min still overrides it.
  assert.equal(resolveConfidence(0.6, { cap: 0.9, min: 0.5 }).ok, true)
})

await s.run()
