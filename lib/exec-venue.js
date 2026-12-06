/**
 * Resolve which venue an approved ticket may execute on, and the credentials
 * that venue needs.
 *
 * This is the decision point that used to live inline in `lb_execute_ticket`:
 * read the mode exactly once, then every later gate uses that read. Re-reading
 * after an await was how a mid-flight switch to paper could still reach the
 * live submit path with live credentials.
 *
 * All collaborators are injected so the matrix (paper / broker-paper / live,
 * shadow tickets, token audience) is testable without a broker.
 */

const REQUIRED = [
  'paperOnlyRefusal',
  'ticketModeMismatch',
  'ticketVenues',
  'paperCredentials',
  'brokerPaperAccount',
  'requireCredentials',
  'credentials',
  'tokenAudience',
  'tokenAudienceMessage',
]

export function createExecVenue(deps = {}) {
  for (const name of REQUIRED) {
    if (typeof deps[name] !== 'function') throw new TypeError(`createExecVenue 需要 ${name} 函数。`)
  }
  const {
    effectiveMode = () => 'paper',
    limitsEnforced = () => true,
    paperOnly = false,
    paperOnlyRefusal,
    ticketModeMismatch,
    ticketVenues,
    paperCredentials,
    brokerPaperAccount,
    requireCredentials,
    credentials,
    tokenAudience,
    tokenAudienceMessage,
  } = deps

  return async function resolveExecVenue(pending, { brokerPaperOperator = false } = {}) {
    const mode = effectiveMode()
    const enforceLimits = limitsEnforced()
    const paperOnlyBlocked = paperOnlyRefusal({ paperOnly: paperOnly && !(brokerPaperOperator && mode === 'broker-paper'), mode, action: 'execute' })
    if (paperOnlyBlocked) throw new Error(paperOnlyBlocked)
    const broker = mode === 'broker-paper'

    // An approval belongs to the mode it was granted in: switching paper→live in
    // between must not upgrade an old paper ticket into a broker order.
    const modeCheck = ticketModeMismatch(pending, mode)
    if (modeCheck) throw new Error(`[${modeCheck.code}] ${modeCheck.message}`)

    // A shadow ticket is signed with book=paper/broker-paper: even in live mode it
    // may only fill the simulated ledger or the Longbridge paper account, so it
    // must not require live credentials or a live confirm.
    const venues = ticketVenues({ pending, mode })
    const { shadow, shadowBroker, brokerVenue, liveLike } = venues

    let creds = null
    let brokerPaperResolved = null
    if (shadowBroker) {
      brokerPaperResolved = await paperCredentials()
      if (!brokerPaperResolved) {
        throw new Error(
          '[PAPER_TOKEN_REQUIRED] 这张影子单要提交到长桥模拟账户，但当前没有模拟盘凭证；' +
            '请配置 paperCredentialsFile，或切到长桥模拟盘后再执行。',
        )
      }
      creds = (await brokerPaperAccount(brokerPaperResolved)).creds
    } else if (mode === 'live' && !shadow) creds = await requireCredentials()
    else if (broker) creds = (await brokerPaperAccount()).creds
    else creds = (await credentials()).creds

    // A paper-trading token must never reach the live submit path. The broker
    // would accept it and fill the paper account while the plugin reports live.
    const audienceBlocked = tokenAudienceMessage({
      mode,
      shadow,
      shadowBroker,
      brokerVenue,
      kind: tokenAudience(creds).kind,
    })
    if (audienceBlocked) throw new Error(audienceBlocked)

    return { mode, broker, enforceLimits, shadow, shadowBroker, brokerVenue, liveLike, creds, brokerPaperResolved }
  }
}
