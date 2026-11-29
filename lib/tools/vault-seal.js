// Vault sealing is a tool handler, not runtime state: the only things it needs
// are a way to reach DPAPI, the configured plaintext path, and the audit sink.
// Keeping it injectable means the four outcomes (bad confirm, no DPAPI, no
// plaintext, sealed) can be checked without touching the real credential file.

import { confirmPhraseMatches } from '../tool-args.js'

export const VAULT_SEAL_DESCRIPTION =
  '把明文凭证文件加密进 DPAPI 保险箱，并把明文移走（改名为 .sealed-<时间戳> 备份）。' +
  '之后任何工具只能看到“已配置”，读不到明文。确认输入必须严格等于 SEAL。'

export const VAULT_SEAL_PARAMETERS = {
  confirm: { type: 'string', required: true, description: '必须严格等于 SEAL。' },
}

export function createVaultSeal({ settings, auditFile, audit, vault }) {
  return async function execute(args) {
    if (!confirmPhraseMatches(args, 'SEAL', { trim: false })) {
      throw new Error('要把凭证封存，必须把 confirm 设成 SEAL。')
    }
    if (!vault.isAvailable()) {
      throw new Error('当前环境没有可用的 DPAPI（仅 Windows 支持）。')
    }
    const plainFile = settings.credentialsFile || undefined
    const plain = vault.readPlainCredentials(plainFile)
    if (!plain) {
      throw new Error('没找到可封存的明文凭证；请先按 README 写入 %USERPROFILE%\\.longbridge\\openapi.json。')
    }
    const vaultPath = vault.sealCredentials(plain)
    const backup = vault.quarantinePlainFile(plainFile)
    audit(auditFile, { event: 'vault.sealed', vault: vaultPath, plaintextBackup: backup })
    return [
      `凭证已加密到 ${vaultPath}（DPAPI，仅当前 Windows 用户可解）。`,
      backup ? `明文已移动为 ${backup}，确认工具能正常拉到行情后可手动删除。` : '没有找到明文文件需要移动。',
    ].join('\n')
  }
}
