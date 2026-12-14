import { randomUUID } from 'node:crypto'

// Actor identity is the host-owned Agent object, not a session name or tool arg.
// Pairing codes locate requests only; panel authentication is enforced by caller.
export function createAgentPaperBindings({ now = Date.now } = {}) {
  const pending = new Map()
  let bindings = new WeakMap()
  // Keep the authority keyed by object identity; an operator read must not keep sessions alive.
  const actors = new Set()
  function visit(fn) {
    for (const ref of actors) {
      const actor = ref.deref()
      const row = actor && bindings.get(actor)
      if (!row || row.expiresAt <= now() || row.revision !== revision(row.pipelineId)) actors.delete(ref)
      else fn(actor, row)
    }
  }
  const pipelineRevisions = new Map()
  const revision = pipeline => pipelineRevisions.get(pipeline) ?? 0
  const permitted = new Set(['inspect', 'evidence', 'manage', 'propose', 'trade', 'paper-direct', 'knowledge'])
  const actorOk = actor => actor && typeof actor === 'object' && typeof actor.id === 'string' && actor.id.length > 0
  function prune() {
    for (const [key, row] of pending) if (row.expiresAt <= now()) pending.delete(key)
  }
  return {
    request(actor, epoch) {
      if (!actorOk(actor)) return null
      prune()
      const existing = [...pending.values()].find(row => row.actor === actor && row.epoch === epoch)
      if (existing) return existing.id
      if (pending.size >= 32) return null
      const id = randomUUID()
      pending.set(id, { id, actor, epoch, expiresAt: now() + 120_000 })
      return id
    },
    list(epoch) {
      prune()
      return [...pending.values()].filter(row => row.epoch === epoch).map(({ id, actor, expiresAt }) => ({ id, agentId: actor.id, expiresAt }))
    },
    grants({ pipelineId, account, epoch }) {
      const result = []
      visit((actor, row) => {
        if (row.pipelineId === pipelineId && row.account === account && row.epoch === epoch) {
          result.push({ agentId: actor.id, permissions: [...row.permissions], expiresAt: Number.isFinite(row.expiresAt) ? row.expiresAt : null })
        }
      })
      return result
    },
    bind(id, { pipelineId, account, epoch, permissions, expiresAt = Infinity }) {
      prune()
      const row = pending.get(id)
      const at = now()
      if (!row || row.epoch !== epoch || !/^PL[0-9]{6,}$/.test(pipelineId) || !account || (typeof account !== 'object' && !(typeof account === 'string' && /^[a-f0-9]{64}$/.test(account))) ||
          !Number.isSafeInteger(epoch) || epoch < 0 || !Array.isArray(permissions) || !permissions.length ||
          permissions.some(p => !permitted.has(p)) || (!(expiresAt === Infinity || Number.isFinite(expiresAt))) || expiresAt <= at) return false
      pending.delete(id)
      let indexed = false
      visit(actor => { if (actor === row.actor) indexed = true })
      if (!indexed) actors.add(new WeakRef(row.actor))
      bindings.set(row.actor, { pipelineId, account, epoch, revision: revision(pipelineId), permissions: new Set(permissions), expiresAt: expiresAt === Infinity ? Infinity : Math.min(expiresAt, at + 30 * 60_000) })
      return true
    },
    check(actor, { pipelineId, account, epoch, permission, venue, paperOnly }) {
      const binding = actorOk(actor) && bindings.get(actor)
      if (!binding || venue !== 'broker-paper' || paperOnly !== true || binding.expiresAt <= now() ||
          binding.pipelineId !== pipelineId || binding.account !== account || binding.epoch !== epoch || !binding.permissions.has(permission)) return null
      // A fresh binding for the same scope must not revive an old approval.
      const current = () => bindings.get(actor) === binding && binding.expiresAt > now() && revision(pipelineId) === binding.revision
      return current() ? current : null
    },
    allows(actor, scope) { return Boolean(this.check(actor, scope)) },
    clear() {
      // Previously issued check() closures must stay false even after rebinding.
      bindings = new WeakMap()
      pending.clear()
      actors.clear()
      pipelineRevisions.clear()
    },
    revokePipeline(pipeline) { pipelineRevisions.set(pipeline, revision(pipeline) + 1) },
    revoke(actor) { if (actorOk(actor)) bindings.delete(actor) },
  }
}
