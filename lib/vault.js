// Credential vault: the API secrets are encrypted with Windows DPAPI (CurrentUser)
// and only decrypted inside the plugin process for the duration of a call.
// The plaintext travels over the stdin/stdout of a short-lived PowerShell child:
// no temporary file is ever written, so a crash cannot leave secrets on disk.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// Mirrors vendor/dpapi.ps1 (same ProtectedData/CurrentUser scope) but streams the
// payload instead of handing over file paths. Keeping it inline means the vault
// has no dependency on a writable temp directory.
const DPAPI_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  'Add-Type -AssemblyName System.Security',
  '$stdin = [Console]::OpenStandardInput()',
  '$buffer = New-Object System.IO.MemoryStream',
  '$stdin.CopyTo($buffer)',
  '$text = [Text.Encoding]::UTF8.GetString($buffer.ToArray())',
  '$mode = $env:LBTRADE_DPAPI_MODE',
  'if ($mode -eq "protect") {',
  '  $plain = [Text.Encoding]::UTF8.GetBytes($text)',
  '  $cipher = [Security.Cryptography.ProtectedData]::Protect($plain, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '  $result = [Convert]::ToBase64String($cipher)',
  '} else {',
  '  $cipher = [Convert]::FromBase64String($text.Trim())',
  '  $plain = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '  $result = [Text.Encoding]::UTF8.GetString($plain)',
  '}',
  '$stdout = [Console]::OpenStandardOutput()',
  '$bytes = [Text.Encoding]::UTF8.GetBytes($result)',
  '$stdout.Write($bytes, 0, $bytes.Length)',
  '$stdout.Flush()',
].join(String.fromCharCode(10))

let cached = null
let cachedFile = ''
let cachedMtime = 0

export function defaultVaultFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.dsh', 'longbridge-trader', 'vault.json')
}

export function defaultPlainFile() {
  const home = process.env.USERPROFILE || process.env.HOME || '.'
  return path.join(home, '.longbridge', 'openapi.json')
}

/**
 * Run the DPAPI helper with the payload on stdin and the result on stdout.
 * Nothing touches the filesystem, so there is no temp file to clean up (and no
 * leftover plaintext when the process is killed mid-call).
 */
function runDpapi(mode, input) {
  const result = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', DPAPI_SCRIPT],
    {
      input: String(input),
      encoding: 'utf8',
      timeout: 20000,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, LBTRADE_DPAPI_MODE: mode },
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) {
    const lines = String(result.stderr || '')
      .split(String.fromCharCode(10))
      .map((line) => line.trim())
      .filter(Boolean)
    throw new Error(`DPAPI helper 执行失败${lines.length ? `：${lines[lines.length - 1]}` : ''}`)
  }
  const output = String(result.stdout || '').trim()
  if (!output) throw new Error('DPAPI helper 没有返回数据')
  return output
}

export function isVaultAvailable() {
  return process.platform === 'win32'
}

/** Encrypt an arbitrary string with DPAPI (CurrentUser). */
export function protectText(text) {
  if (!isVaultAvailable()) throw new Error('当前环境没有可用的 DPAPI（仅 Windows 支持加密保险箱）。')
  return runDpapi('protect', String(text))
}

/** Decrypt a string produced by protectText. Throws when the blob is not ours. */
export function unprotectText(cipher) {
  return runDpapi('unprotect', String(cipher))
}

/** Encrypt and persist credentials; returns the vault path. */
export function sealCredentials(creds, vaultFile = defaultVaultFile()) {
  if (!isVaultAvailable()) throw new Error('当前环境没有可用的 DPAPI（仅 Windows 支持加密保险箱）。')
  const cipher = runDpapi('protect', JSON.stringify(creds))
  mkdirSync(path.dirname(vaultFile), { recursive: true })
  writeFileSync(vaultFile, `${JSON.stringify({ v: 1, cipher }, null, 2)}\n`, 'utf8')
  cached = { ...creds }
  cachedFile = path.resolve(vaultFile)
  cachedMtime = statSync(vaultFile).mtimeMs
  return vaultFile
}

/**
 * Decrypt the stored credentials.
 * Missing file: null, so callers may fall back to another credential source.
 * File present but unreadable: a `VAULT_BROKEN` error, so callers must surface
 * "保险箱损坏，已降级" instead of pretending no vault was ever configured.
 */
export function openVault(vaultFile = defaultVaultFile()) {
  const resolved = path.resolve(vaultFile)
  const mtime = existsSync(resolved) ? statSync(resolved).mtimeMs : 0
  if (cached && cachedFile === resolved && cachedMtime === mtime) return cached
  if (!existsSync(resolved)) return null
  const broken = (detail) => {
    const error = new Error(
      `[VAULT_BROKEN] 保险箱文件存在但无法解密（${vaultFile}）：${detail}。` +
        '请重新执行 lb_vault_seal，或删除该文件后重新配置凭证。',
    )
    error.code = 'VAULT_BROKEN'
    error.vaultFile = vaultFile
    return error
  }
  let raw
  try {
    raw = JSON.parse(readFileSync(resolved, 'utf8'))
  } catch (error) {
    throw broken(`JSON 解析失败：${error?.message ?? error}`)
  }
  if (!raw?.cipher) throw broken('缺少 cipher 字段')
  let plain
  try {
    plain = runDpapi('unprotect', String(raw.cipher))
  } catch (error) {
    throw broken(`DPAPI 解密失败：${error?.message ?? error}`)
  }
  let creds
  try {
    creds = JSON.parse(plain)
  } catch (error) {
    throw broken(`明文不是 JSON：${error?.message ?? error}`)
  }
  if (!creds?.appKey || !creds?.appSecret || !creds?.accessToken) throw broken('缺少 appKey/appSecret/accessToken')
  cached = { appKey: String(creds.appKey), appSecret: String(creds.appSecret), accessToken: String(creds.accessToken) }
  cachedFile = resolved
  cachedMtime = mtime
  return cached
}

/** Read the plaintext bootstrap file, if the user has not sealed it yet. */
export function readPlainCredentials(file = defaultPlainFile()) {
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    if (raw?.appKey && raw?.appSecret && raw?.accessToken) {
      return { appKey: String(raw.appKey), appSecret: String(raw.appSecret), accessToken: String(raw.accessToken) }
    }
  } catch {
    // Reported by the caller.
  }
  return null
}

/** Move the plaintext file out of the way after sealing; returns the backup path. */
export function quarantinePlainFile(file = defaultPlainFile()) {
  if (!existsSync(file)) return null
  const backup = `${file}.sealed-${Date.now()}`
  renameSync(file, backup)
  return backup
}

/** Test hook: forget the in-memory copy. */
export function forgetVault() {
  cached = null
}
