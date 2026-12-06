// HTTP-shaped errors used by the panel routes and the human-only gate.
//
// `lib/server.js` turns `{status, code}` into a JSON response; tools call
// `humanOnly()` for mutations that must never be performed by an agent. The
// helpers live here so both layers share one code/message contract.
class PanelError extends Error {}

export function uiError(status, code, message) {
  return Object.assign(new PanelError(message), { status, code })
}

export function isUiError(error) {
  return error instanceof PanelError
}

// Human-only mutations: the tool path cannot prove who is calling, and a crew
// token only proves "some agent was handed this pipeline". Anything that
// changes capital, whitelists, teams or evidence ownership must therefore be
// done from the panel (session-authenticated), never from a tool call.
export function humanOnly() {
  throw uiError(403, 'HUMAN_ONLY', '[HUMAN_ONLY] 该操作只能由人在面板中完成；工具调用一律拒绝。')
}
