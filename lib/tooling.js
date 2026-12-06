// DSH tool-definition plumbing: locate the host's `defineTool`, wrap handlers so
// failures stay actionable, and keep the shared output schema in one place.

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { explainError } from './sdk.js'
import { clampToolText } from './format.js'
import { isUiError } from './ui-errors.js'

/** Candidate absolute paths of the installed `@deepseek-ai/dsh-tools` entry. */
function dshToolsCandidates() {
  const candidates = []
  const add = (dir) => {
    if (!dir) return
    candidates.push(path.join(dir, 'dsh-tools', 'lib', 'index.js'))
    candidates.push(path.join(dir, 'node_modules', '@deepseek-ai', 'dsh-tools', 'lib', 'index.js'))
  }
  if (process.env.DSH_INSTALL_DIR) add(path.dirname(process.env.DSH_INSTALL_DIR))
  const resources = process.resourcesPath || ''
  if (resources) add(path.join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai'))
  if (process.execPath) {
    const root = path.dirname(process.execPath)
    add(path.join(root, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai'))
  }
  return candidates
}

/**
 * Resolve `defineTool` from the running DSH installation.
 * A linked bundle lives outside the profile, so the bare `@deepseek-ai/dsh-tools`
 * specifier does not resolve there; importing the installed file by absolute path
 * keeps one module instance shared with `ctx.tools`.
 */
export async function loadDshTools() {
  try {
    return await import('@deepseek-ai/dsh-tools')
  } catch (bareError) {
    for (const entry of dshToolsCandidates()) {
      try {
        return await import(pathToFileURL(entry).href)
      } catch {
        // Try the next candidate location.
      }
    }
    throw bareError
  }
}

const { defineTool } = await loadDshTools()

/** Optional observer for one record per tool call (T3.1 audit ledger). */
let toolAudit = null
export function setToolAudit(fn) {
  toolAudit = typeof fn === 'function' ? fn : null
}

function noteCall(entry) {
  if (!toolAudit) return
  try {
    toolAudit(entry)
  } catch {
    // An audit sink must never break the tool it observes.
  }
}

/** Register a tool whose failures reach the model as one actionable sentence. */
export function tool(options) {
  const run = options.execute
  return defineTool({
    ...options,
    async execute(args, exec) {
      const started = Date.now()
      try {
        const value = clampToolText(await run(args, exec))
        noteCall({
          tool: options.name,
          ok: true,
          code: null,
          ms: Date.now() - started,
          bytes: typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : null,
        })
        return value
      } catch (error) {
        const message = String(error?.message ?? error ?? '')
        const panelError = isUiError(error)
        const code = panelError ? error.code : /^\[([A-Z][A-Z0-9_]*)\]/.exec(message)?.[1] ?? null
        noteCall({ tool: options.name, ok: false, code, ms: Date.now() - started })
        // The browser panel also calls these handlers directly. Keep our typed
        // reauthorization denial intact; provider errors are still translated.
        if (panelError) throw error
        // Our own failures already start with a code and a full sentence; passing
        // them through explainError could rewrite a net-ish word into "连接失败"
        // and lose the code the caller needs to branch on.
        if (/^\[[A-Z][A-Z0-9_]*\]/.test(message)) throw error instanceof Error ? error : new Error(message)
        throw new Error(explainError(error))
      }
    },
  })
}

export const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: value }],
}

export function enumName(enumObject, value) {
  if (!enumObject) return String(value)
  for (const [key, member] of Object.entries(enumObject)) {
    if (member === value) return key
  }
  return String(value)
}

export function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      // Structured, not text-matched: callers used to decide "did this order reach
      // the broker?" by regexing 超时 out of a message, so an English timeout read
      // as a clean rejection and the ticket (and the daily slot) came back.
      const error = new Error(`${label} 超时（${ms}ms），结果未知。`)
      error.code = 'TIMEOUT'
      error.definitive = false
      reject(error)
    }, ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        // A network-level failure is not a rejection either: the request may have
        // been received and the response lost.
        if (error && error.definitive === undefined) error.definitive = !isNetworkError(error)
        reject(error)
      },
    )
  })
}

const NETWORK_ERROR_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET'])

/** Transport failures mean "unknown"; a broker business error means "refused". */
export function isNetworkError(error) {
  if (!error) return false
  if (NETWORK_ERROR_CODES.has(error.code)) return true
  if (/^(ECONN|ETIMEDOUT|EAI_AGAIN|EPIPE|ENOTFOUND)/.test(String(error.code || ''))) return true
  return /socket hang up|network|fetch failed|aborted/i.test(String(error.message || ''))
}
