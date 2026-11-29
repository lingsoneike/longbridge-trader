/** Did the broker possibly receive the order? Timeouts and socket resets are
 *  ambiguous; a definitive rejection is not. Both the submit path and the
 *  execute-ticket path must classify the same way, so the rule lives here. */
export function isUnknownSubmitOutcome(error) {
  return error?.definitive === false || error?.code === 'TIMEOUT'
}

/** Fill in `definitive` on errors that do not carry it (the transport layer
 *  does not know whether a socket reset was before or after the broker read),
 *  then report the journal state the intent should take. */
export function classifySubmitError(error, { isNetworkError }) {
  if (error && error.definitive === undefined) {
    error.definitive = !isNetworkError(error)
  }
  const unknown = isUnknownSubmitOutcome(error)
  return { unknown, state: unknown ? 'unknown' : 'rejected' }
}
