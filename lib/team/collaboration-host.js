/**
 * No supported isolated Agent factory is available in DSH 0.2.2-rc.5.
 * `agents.create()` can persist the round and scope the live tools, but an
 * ordinary Web fork can copy a subagent's queued input into a new Agent
 * without those tool restrictions. Do not submit a round to that factory.
 */
export function createCollaborationHost(_ctx) {
  return null
}
