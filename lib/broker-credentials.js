/**
 * Longbridge credential resolution for the broker paths.
 *
 * Three audiences exist and must not be confused: the CLI OAuth token (live
 * only), the live OpenAPI token, and the paper token (`lb_papertrading`). A live
 * and a paper account need different access tokens, so paper credentials are
 * resolved separately and never fall back to a live token.
 */

export function createBrokerCredentials(deps = {}) {
  const required = ['ctx', 'settings', 'readCredentialsFile', 'resolveCredentials', 'tokenAudience', 'contexts', 'withTimeout']
  for (const name of required) {
    if (deps[name] === undefined) throw new TypeError(`createBrokerCredentials 需要 ${name}。`)
  }
  const { ctx, settings, readCredentialsFile, resolveCredentials, tokenAudience, contexts, withTimeout } = deps

  async function credentials() {
    return resolveCredentials(ctx, settings)
  }

  async function requireCredentials() {
    const resolved = await credentials()
    if (!resolved.creds) {
      throw new Error(
        `尚未配置长桥 OpenAPI 凭证。\n${(resolved.missing || []).map((m) => `- ${m}`).join('\n')}\n` +
          '到 open.longbridge.com 完成开发者认证、创建应用后，把 App Key / App Secret / Access Token 写入 ' +
          '`%USERPROFILE%\\.longbridge\\openapi.json`（或设置 credentialsFile），格式：' +
          '{"appKey":"…","appSecret":"…","accessToken":"…"}。',
      )
    }
    return resolved.creds
  }

  /** The Longbridge paper account credentials.
   *  A live account and a paper account need different access tokens. If the user
   *  configured a separate paper credential file, use it; otherwise accept the
   *  current credentials only when they are already a paper token. */
  async function paperCredentials() {
    if (settings.paperCredentialsFile) {
      const direct = readCredentialsFile(settings.paperCredentialsFile)
      if (direct?.creds && tokenAudience(direct.creds).kind === 'paper') return direct
    }
    try {
      const resolved = await credentials()
      if (resolved.creds && tokenAudience(resolved.creds).kind === 'paper') return resolved
    } catch {
      // no credentials at all
    }
    return null
  }

  /** The Longbridge paper account: credentials only, never the CLI.
   *  The CLI token belongs to the user's live OAuth session; using it here would
   *  silently turn a paper-mode operation into a live-account read. */
  async function brokerPaperAccount(resolved = null) {
    const cred = resolved || (await paperCredentials())
    if (!cred?.creds) {
      throw new Error('[PAPER_TOKEN_REQUIRED] 长桥模拟盘需要 OpenAPI 模拟盘凭证；当前没有可用凭证。')
    }
    const audience = tokenAudience(cred.creds)
    if (audience.kind !== 'paper') {
      throw new Error(
        '[PAPER_TOKEN_REQUIRED] 当前凭证不是长桥模拟盘 token（lb_papertrading），' +
          '拒绝把它当作模拟账户使用；请换回模拟盘 token。',
      )
    }
    return { creds: cred.creds, trade: contexts(cred.creds).trade }
  }

  return { credentials, requireCredentials, paperCredentials, brokerPaperAccount }
}
