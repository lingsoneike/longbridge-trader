// The panel has one dispatch table. Resolving an action name and producing the
// exact BAD_ACTION message are easy to get subtly wrong (prototype keys,
// case, empty refresh), so they live here and are tested directly.

export function actionNames(actions) {
  return ['refresh', ...Object.keys(actions)]
}

export function pickPanelAction(actions, raw) {
  const action = String(raw ?? '').trim().toLowerCase()
  if (action === 'refresh' || action === '') return { kind: 'refresh' }
  if (!Object.prototype.hasOwnProperty.call(actions, action)) {
    return {
      kind: 'error',
      error: {
        status: 400,
        code: 'BAD_ACTION',
        message: `action 只能是 ${actionNames(actions).join(' / ')}。`,
      },
    }
  }
  return { kind: 'run', handler: actions[action] }
}
