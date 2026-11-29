import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createVaultSeal } from '../../lib/tools/vault-seal.js'

const s = suite('tool-vault-seal')

function harness({ available = true, plain = { appKey: 'k' }, sealed = 'C:/vault/sealed.json', backup = 'C:/creds.json.sealed-1' } = {}) {
  const audits = []
  const calls = []
  const vault = {
    isAvailable: () => available,
    readPlainCredentials: (file) => {
      calls.push(['read', file])
      return plain
    },
    sealCredentials: (value) => {
      calls.push(['seal', value])
      return sealed
    },
    quarantinePlainFile: (file) => {
      calls.push(['quarantine', file])
      return backup
    },
  }
  const execute = createVaultSeal({
    settings: { credentialsFile: 'C:/creds.json' },
    auditFile: 'C:/audit.jsonl',
    audit: (file, entry) => audits.push([file, entry]),
    vault,
  })
  return { execute, audits, calls }
}

s.test('a confirm other than SEAL is refused before touching the vault', async () => {
  const { execute, calls } = harness()
  await assert.rejects(() => execute({ confirm: 'seal' }), /必须把 confirm 设成 SEAL/)
  assert.deepEqual(calls, [])
})

s.test('a host without DPAPI is refused', async () => {
  const { execute, calls } = harness({ available: false })
  await assert.rejects(() => execute({ confirm: 'SEAL' }), /没有可用的 DPAPI/)
  assert.deepEqual(calls, [])
})

s.test('no plaintext file means nothing to seal', async () => {
  const { execute, calls } = harness({ plain: null })
  await assert.rejects(() => execute({ confirm: 'SEAL' }), /没找到可封存的明文凭证/)
  assert.deepEqual(calls, [['read', 'C:/creds.json']])
})

s.test('sealing reports the vault path and the moved plaintext backup', async () => {
  const { execute, audits, calls } = harness()
  const text = await execute({ confirm: 'SEAL' })
  assert.match(text, /凭证已加密到 C:\/vault\/sealed\.json/)
  assert.match(text, /明文已移动为 C:\/creds\.json\.sealed-1/)
  assert.deepEqual(calls, [
    ['read', 'C:/creds.json'],
    ['seal', { appKey: 'k' }],
    ['quarantine', 'C:/creds.json'],
  ])
  assert.equal(audits.length, 1)
  assert.equal(audits[0][0], 'C:/audit.jsonl')
  assert.deepEqual(audits[0][1], { event: 'vault.sealed', vault: 'C:/vault/sealed.json', plaintextBackup: 'C:/creds.json.sealed-1' })
})

await s.run()
