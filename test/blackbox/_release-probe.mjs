import assert from 'node:assert/strict'

// Only the synthetic build in timed-research-records may pass the Host probe.
export const probe = { calls:0, failAt:0 }
export function checkResearchRelease(scope) {
  assert.equal(scope.endpoint,'https://no-network.invalid/chat/completions')
  assert.equal(scope.sha256,'b'.repeat(64))
  if (++probe.calls === probe.failAt) {
    throw Object.assign(new Error('fixture mismatch'),{code:'RESEARCH_RELEASE_UNAVAILABLE'})
  }
}
