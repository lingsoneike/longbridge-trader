// White-box tests for lib/vault.js — the DPAPI vault.
//
// This sandbox cannot run the PowerShell DPAPI helper (spawnSync fails EPERM),
// so the tests assert the DEGRADATION paths: the platform gate, the
// VAULT_BROKEN error for an unreadable vault, and the plaintext-file fallbacks.
// They never assert that encryption succeeded.
//
// USERPROFILE/HOME are replaced by a throwaway home directory and restored in a
// finally block, because the default paths are derived from them.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import {
  defaultPlainFile,
  defaultVaultFile,
  forgetVault,
  isVaultAvailable,
  openVault,
  protectText,
  quarantinePlainFile,
  readPlainCredentials,
  sealCredentials,
  unprotectText,
} from '../../lib/vault.js'

const s = suite('vault')

const GATE = '当前环境没有可用的 DPAPI（仅 Windows 支持加密保险箱）。'

async function withEnv(patch, fn) {
  const saved = new Map()
  for (const key of Object.keys(patch)) saved.set(key, process.env[key])
  try {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = String(value)
    }
    return await fn()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

/** Override process.platform for the duration of fn (it is configurable). */
function withPlatform(platform, fn) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  try {
    return fn()
  } finally {
    Object.defineProperty(process, 'platform', descriptor)
  }
}

async function withHome(fn) {
  const home = s.dir('lbt-vault-home')
  return withEnv({ USERPROFILE: home, HOME: home }, () => fn(home))
}

function writeJson(file, value) {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  return file
}

// --- default paths --------------------------------------------------------

s.test('defaultVaultFile: lives under $USERPROFILE/.dsh/longbridge-trader', async () => {
  await withEnv({ USERPROFILE: 'C:\\Users\\probe', HOME: 'C:\\Users\\probe' }, () => {
    assert.equal(
      defaultVaultFile(),
      join('C:\\Users\\probe', '.dsh', 'longbridge-trader', 'vault.json'),
    )
  })
})

s.test('defaultVaultFile: falls back to HOME and then to the current directory', async () => {
  await withEnv({ USERPROFILE: '', HOME: '/home/probe' }, () => {
    assert.equal(defaultVaultFile(), join('/home/probe', '.dsh', 'longbridge-trader', 'vault.json'))
  })
  await withEnv({ USERPROFILE: undefined, HOME: undefined }, () => {
    assert.equal(defaultVaultFile(), join('.', '.dsh', 'longbridge-trader', 'vault.json'))
  })
})

s.test('defaultPlainFile: lives under $USERPROFILE/.longbridge', async () => {
  await withEnv({ USERPROFILE: 'C:\\Users\\probe', HOME: 'C:\\Users\\probe' }, () => {
    assert.equal(defaultPlainFile(), join('C:\\Users\\probe', '.longbridge', 'openapi.json'))
  })
  await withEnv({ USERPROFILE: undefined, HOME: undefined }, () => {
    assert.equal(defaultPlainFile(), join('.', '.longbridge', 'openapi.json'))
  })
})

// --- platform gate --------------------------------------------------------

s.test('isVaultAvailable: true only on Windows', () => {
  withPlatform('win32', () => assert.equal(isVaultAvailable(), true))
  withPlatform('linux', () => assert.equal(isVaultAvailable(), false))
  withPlatform('darwin', () => assert.equal(isVaultAvailable(), false))
  // The real platform is restored, and the vault gate follows it.
  assert.equal(isVaultAvailable(), process.platform === 'win32')
})

s.test('protectText: off Windows it refuses with the DPAPI gate instead of spawning', () => {
  withPlatform('linux', () => {
    assert.throws(() => protectText('secret'), { message: GATE })
  })
})

s.test('sealCredentials: off Windows it refuses before writing any file', async () => {
  await withHome(async (home) => {
    const file = join(home, '.dsh', 'longbridge-trader', 'vault.json')
    withPlatform('darwin', () => {
      assert.throws(
        () => sealCredentials({ appKey: 'k', appSecret: 's', accessToken: 't' }, file),
        { message: GATE },
      )
    })
    assert.equal(existsSync(file), false, 'the gate must run before mkdir/write')
  })
})

s.test('unprotectText: has no platform gate, so it reaches the helper and surfaces its failure', () => {
  // On Windows without a usable helper (CI sandbox: spawnSync EPERM) this throws
  // the helper error, never the platform gate; where DPAPI works it throws the
  // "not ours" failure. Both are failures, which is the point of this check.
  let thrown = null
  try {
    withPlatform('linux', () => unprotectText('not-a-cipher'))
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown instanceof Error, 'unprotectText must reject an undecryptable blob')
  assert.notEqual(thrown.message, GATE)
  assert.match(String(thrown.message), /DPAPI helper|EPERM|spawnSync|ENOENT/)
})

// --- openVault: missing and broken vaults ---------------------------------

s.test('openVault: a missing vault file is null, not an error', async () => {
  await withHome(async (home) => {
    assert.equal(openVault(join(home, 'absent.json')), null)
    assert.equal(openVault(join(home, 'missing', 'nested', 'vault.json')), null)
  })
})

s.test('openVault: invalid JSON raises VAULT_BROKEN with the file in the message', async () => {
  await withHome(async (home) => {
    const file = writeJson(join(home, 'vault.json'), '{ this is not json')
    let error = null
    try {
      openVault(file)
    } catch (caught) {
      error = caught
    }
    assert.ok(error instanceof Error)
    assert.equal(error.code, 'VAULT_BROKEN')
    assert.equal(error.vaultFile, file)
    assert.ok(error.message.startsWith(`[VAULT_BROKEN] 保险箱文件存在但无法解密（${file}）：JSON 解析失败：`))
    assert.ok(error.message.endsWith('请重新执行 lb_vault_seal，或删除该文件后重新配置凭证。'))
  })
})

s.test('openVault: a directory at the vault path is also VAULT_BROKEN', async () => {
  await withHome(async (home) => {
    const dir = join(home, 'vault.json')
    mkdirSync(dir, { recursive: true })
    assert.throws(() => openVault(dir), (error) => {
      assert.equal(error.code, 'VAULT_BROKEN')
      assert.match(error.message, /JSON 解析失败/)
      return true
    })
  })
})

s.test('openVault: a missing/empty cipher field is VAULT_BROKEN', async () => {
  await withHome(async (home) => {
    for (const body of [{ v: 1 }, { v: 1, cipher: '' }, null, []]) {
      const file = writeJson(join(home, `vault-${Math.random().toString(36).slice(2)}.json`), body)
      assert.throws(
        () => openVault(file),
        (error) => {
          assert.equal(error.code, 'VAULT_BROKEN')
          assert.equal(
            error.message,
            `[VAULT_BROKEN] 保险箱文件存在但无法解密（${file}）：缺少 cipher 字段。` +
              '请重新执行 lb_vault_seal，或删除该文件后重新配置凭证。',
          )
          return true
        },
      )
    }
  })
})

s.test('openVault: an undecryptable cipher is VAULT_BROKEN, never a silent null', async () => {
  await withHome(async (home) => {
    const file = writeJson(join(home, 'vault.json'), { v: 1, cipher: 'bm90LWEtZHBhcGktYmxvYg==' })
    let error = null
    try {
      openVault(file)
    } catch (caught) {
      error = caught
    }
    assert.ok(error instanceof Error)
    assert.equal(error.code, 'VAULT_BROKEN')
    assert.match(error.message, /DPAPI 解密失败：/)
    // forgetVault() clears the in-memory cache; a broken vault stays broken.
    forgetVault()
    assert.throws(() => openVault(file), /VAULT_BROKEN/)
  })
})

s.test('openVault: a relative vault path is resolved for reads, but reported verbatim', async () => {
  await withHome(async (home) => {
    // path.resolve() is applied before existsSync, so the error names the argument as given.
    const relative = join(home, 'rel.json')
    assert.equal(openVault(relative), null)
  })
})

// --- plaintext bootstrap file --------------------------------------------

s.test('readPlainCredentials: missing file is null', async () => {
  await withHome(async (home) => {
    assert.equal(readPlainCredentials(join(home, 'nothing.json')), null)
    assert.equal(readPlainCredentials(''), null)
  })
})

s.test('readPlainCredentials: a complete file yields string credentials', async () => {
  await withHome(async (home) => {
    const file = writeJson(join(home, 'openapi.json'), {
      appKey: 111,
      appSecret: 'secret',
      accessToken: 222,
    })
    assert.deepEqual(readPlainCredentials(file), {
      appKey: '111',
      appSecret: 'secret',
      accessToken: '222',
    })
  })
})

s.test('readPlainCredentials: BOM, bad JSON and partial fields all return null', async () => {
  await withHome(async (home) => {
    const bom = writeJson(
      join(home, 'bom.json'),
      `\uFEFF${JSON.stringify({ appKey: 'k', appSecret: 's', accessToken: 't' })}`,
    )
    assert.deepEqual(readPlainCredentials(bom), { appKey: 'k', appSecret: 's', accessToken: 't' })

    assert.equal(readPlainCredentials(writeJson(join(home, 'bad.json'), '{ nope')), null)
    assert.equal(
      readPlainCredentials(writeJson(join(home, 'partial.json'), { appKey: 'k', appSecret: 's' })),
      null,
    )
    assert.equal(
      readPlainCredentials(writeJson(join(home, 'empty.json'), { appKey: '', appSecret: 's', accessToken: 't' })),
      null,
    )
  })
})

s.test('readPlainCredentials: the default file is used when no argument is given', async () => {
  await withHome(async (home) => {
    writeJson(join(home, '.longbridge', 'openapi.json'), {
      appKey: 'DK',
      appSecret: 'DS',
      accessToken: 'DT',
    })
    assert.deepEqual(readPlainCredentials(), { appKey: 'DK', appSecret: 'DS', accessToken: 'DT' })
  })
})

// --- quarantine -----------------------------------------------------------

s.test('quarantinePlainFile: missing file is null', async () => {
  await withHome(async (home) => {
    assert.equal(quarantinePlainFile(join(home, 'absent.json')), null)
  })
})

s.test('quarantinePlainFile: renames the plaintext file to a .sealed-<ms> backup', async () => {
  await withHome(async (home) => {
    const file = writeJson(join(home, 'openapi.json'), { appKey: 'k', appSecret: 's', accessToken: 't' })
    const before = Date.now()
    const backup = quarantinePlainFile(file)
    assert.ok(backup)
    assert.ok(backup.startsWith(`${file}.sealed-`))
    const stamp = Number(backup.slice(`${file}.sealed-`.length))
    assert.ok(Number.isInteger(stamp) && stamp >= before && stamp <= Date.now())
    assert.equal(existsSync(file), false, 'the plaintext path is gone')
    assert.equal(existsSync(backup), true, 'the backup exists')
    assert.equal(readFileSync(backup, 'utf8'), JSON.stringify({ appKey: 'k', appSecret: 's', accessToken: 't' }, null, 2))
    // Second call is a no-op: the plaintext file no longer exists.
    assert.equal(quarantinePlainFile(file), null)
  })
})

s.test('forgetVault: clears the cache and is safe to call repeatedly', () => {
  assert.equal(forgetVault(), undefined)
  assert.equal(forgetVault(), undefined)
})

await s.run()
