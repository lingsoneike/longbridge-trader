import assert from 'node:assert/strict'
import { createAgentPaperManagement } from '../../lib/team/agent-paper-management.js'

const actions = ['close-team', 'pause-pipeline']

function round() {
  let now = 100
  let active = true
  let generation = 1
  const actor = { id: 'agent-1' }
  const check = initial => () => generation === initial
  const drafts = createAgentPaperManagement({ now: () => now, isCurrent: row => active && row.actor === actor })
  const input = {
    actor, pipelineId: 'PL000005', account: 'internal-account', epoch: 1,
    action: 'pause-pipeline', current: check(generation),
  }
  return {
    drafts, actor, input,
    setNow: value => { now = value },
    rebind: () => { generation += 1 },
    revoke: () => { active = false },
    restore: () => { active = true },
    current: () => check(generation),
  }
}

for (const action of actions) {
  const tag = action === 'pause-pipeline' ? '暂停计划' : '关闭团队'

  // 创建、校验、脱敏与单次取用（每轮独立注册表）
  {
    const { drafts, actor, input } = round()
    const request = { ...input, action }
    assert.equal(drafts.request({ ...request, action: 'delete-pipeline' }), null)
    assert.equal(drafts.request({ ...request, actor: { ...actor } }), null)
    assert.equal(drafts.request({ ...request, current: undefined }), null)
    assert.equal(drafts.request({ ...request, current: true }), null)
    assert.equal(drafts.request({ ...request, current: () => false }), null)
    const row = drafts.request(request)
    assert.deepEqual(Object.keys(row), ['id', 'pipelineId', 'agentId', 'action', 'expiresAt'])
    assert.equal('account' in row || 'current' in row, false)
    assert.deepEqual(drafts.list('PL000006'), [])
    assert.equal(drafts.take({ ...request, id: row.id, epoch: 2 }), null)
    assert.equal(drafts.take({ ...request, id: row.id, action: action === 'close-team' ? 'pause-pipeline' : 'close-team' }), null)
    assert.equal(drafts.take({ ...request, id: row.id }).actor, actor)
    assert.equal(drafts.take({ ...request, id: row.id }), null)
    console.log(`[${action}] 创建校验、脱敏、范围与单次取用通过`)
  }

  // 先读列表再确认：不是本任务的证明路径，仅验证列表过滤与跨计划独立
  {
    const { drafts, input } = round()
    const request = { ...input, action }
    const otherDrafts = createAgentPaperManagement({ now: () => 100, isCurrent: () => true })
    const otherRow = otherDrafts.request({
      ...request, pipelineId: 'PL000006', actor: { id: 'agent-2' }, current: () => true,
    })
    const row = drafts.request(request)
    assert.deepEqual(drafts.list('PL000006'), [])
    assert.deepEqual(otherDrafts.list('PL000005'), [])
    assert.deepEqual(otherDrafts.list('PL000006').map(item => item.id), [otherRow.id])
    // 独立列表路径：先失效，首个动作就是查看列表
    const rebindBeforeList = round()
    rebindBeforeList.drafts.request({ ...rebindBeforeList.input, action })
    rebindBeforeList.rebind()
    assert.deepEqual(rebindBeforeList.drafts.list(rebindBeforeList.input.pipelineId), [])
    // 另一计划有效草稿仍可独立查看
    assert.deepEqual(otherDrafts.list('PL000006').map(item => item.id), [otherRow.id])
    assert.equal(drafts.take({ ...request, id: row.id }).actor, input.actor)
    console.log(`[${action}] 独立列表过滤与跨计划隔离通过`)
  }

  // 失效后不查列表直接取用：撤权（不先 list）
  {
    const { drafts, input, rebind, revoke, restore, current } = round()
    const request = { ...input, action }
    const stale = drafts.request(request)
    revoke()
    // 失效后首个动作即直接确认（take），不得先读列表
    assert.equal(drafts.take({ ...request, id: stale.id }), null)
    assert.deepEqual(drafts.list(input.pipelineId), [])
    restore()
    rebind()
    const fresh = drafts.request({ ...request, current: current() })
    assert.notEqual(fresh.id, stale.id)
    assert.deepEqual(drafts.list(input.pipelineId).map(item => item.id), [fresh.id])
    assert.equal(drafts.take({ ...request, current: current(), id: fresh.id }).actor, input.actor)
    assert.equal(drafts.take({ ...request, current: current(), id: fresh.id }), null)
    console.log(`[${action}] 失效后不查列表直接取用为空，重配新草稿仅可用一次通过`)
  }

  // 失效后不查列表直接取用：换绑（不先 list）
  {
    const { drafts, input, rebind, current } = round()
    const request = { ...input, action }
    const stale = drafts.request(request)
    rebind()
    assert.equal(drafts.take({ ...request, id: stale.id }), null)
    assert.deepEqual(drafts.list(input.pipelineId), [])
    const fresh = drafts.request({ ...request, current: current() })
    assert.notEqual(fresh.id, stale.id)
    assert.equal(drafts.take({ ...request, current: current(), id: fresh.id }).actor, input.actor)
    console.log(`[${action}] 换绑后不查列表直接取用为空，新草稿仅可用一次通过`)
  }

  // 到期前 1 ms：仍有效且仅成功一次（不先 list，首个动作即 take）
  {
    const { drafts, input, setNow, current } = round()
    const request = { ...input, action }
    const row = drafts.request(request)
    setNow(row.expiresAt - 1)
    assert.equal(drafts.take({ ...request, current: current(), id: row.id }).actor, input.actor)
    assert.equal(drafts.take({ ...request, current: current(), id: row.id }), null)
    assert.deepEqual(drafts.list(input.pipelineId), [])
    console.log(`[${action}] 到期前 1 ms 直接确认成功且仅一次通过`)
  }

  // 恰好到期：首个动作即 take，不得依赖上一次 list 清理
  {
    const { drafts, input, setNow, current } = round()
    const request = { ...input, action }
    const row = drafts.request(request)
    setNow(row.expiresAt)
    assert.equal(drafts.take({ ...request, current: current(), id: row.id }), null)
    assert.deepEqual(drafts.list(input.pipelineId), [])
    console.log(`[${action}] 恰好到期不查列表直接确认为空通过`)
  }

  // 独立列表过滤：失效行被过滤，同时另一计划的草稿仍可查看
  {
    const { drafts, input, setNow, current } = round()
    const request = { ...input, action }
    const row = drafts.request(request)
    const other = createAgentPaperManagement({
      now: () => row.expiresAt,
      isCurrent: () => true,
    })
    const otherRow = other.request({
      ...request, pipelineId: 'PL000006', actor: { id: 'agent-2' }, current: () => true,
    })
    setNow(row.expiresAt - 1)
    assert.deepEqual(drafts.list(input.pipelineId).map(item => item.id), [row.id])
    setNow(row.expiresAt)
    assert.deepEqual(drafts.list(input.pipelineId), [])
    assert.deepEqual(other.list('PL000006').map(item => item.id), [otherRow.id])
    assert.equal(drafts.take({ ...request, current: current(), id: row.id }), null)
    console.log(`[${action}] 列表过滤与另一计划有效草稿独立保留通过`)
  }
}

console.log('Agent management drafts are scoped, redacted, expiring, and single-use for both actions')
