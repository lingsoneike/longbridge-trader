import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCollaborationHost } from '../../lib/team/collaboration-host.js'
import { createCollaboration } from '../../lib/team/collaboration.js'

test('ordinary Agent creation does not enable isolated collaboration', () => {
  const ctx = { agents: { create: () => assert.fail('must not create a durable Agent') } }
  const host = createCollaborationHost(ctx)
  assert.equal(host, null)

  const collaboration = createCollaboration({
    host,
    eligible: () => ({ owner: 'test', key: 'ready' }),
    collect: () => assert.fail('must not collect input for a disabled round'),
  })
  assert.equal(collaboration.view('short').available, false)
  assert.throws(() => collaboration.start('short'), { code: 'COLLABORATION_UNAVAILABLE' })
})
