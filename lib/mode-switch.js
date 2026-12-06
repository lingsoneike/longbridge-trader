import { STATE } from './mode.js'

/** Account eligibility is shared by the read-only view and the transition. */
export function modeAvailabilityRefusal({ next, paperOnly = false, allowBrokerPaperReadOnly = false, allowBrokerPaperOrders = false, paperTokenKind = null, liveReady = true, audienceKind = null }) {
  const paperRead = (allowBrokerPaperReadOnly || allowBrokerPaperOrders) && next === STATE.BROKER_PAPER
  if (paperOnly && next !== STATE.PAPER && !paperRead) {
    return { status: 409, code: 'PAPER_ONLY', message: allowBrokerPaperOrders
      ? '实盘已锁定。面板交易仅允许使用长桥模拟账户。'
      : allowBrokerPaperReadOnly
      ? '实盘已锁定。长桥模拟盘仅供查看，不支持交易。'
      : '当前安装锁定为插件模拟盘，不连接长桥模拟账户或实盘账户。' }
  }
  if (next === 'broker-paper') {
    if (!paperTokenKind) {
      return {
        status: 409,
        code: 'PAPER_TOKEN_REQUIRED',
        message:
          '切到长桥模拟盘需要配置模拟账户的 OpenAPI 凭证（paperCredentialsFile 或当前模拟 token）。',
      }
    }
    if (paperTokenKind !== 'paper') {
      return {
        status: 409,
        code: 'PAPER_TOKEN_REQUIRED',
        message:
          '长桥模拟盘必须使用 lb_papertrading 模拟 token；实盘 token 不能进入模拟通道。',
      }
    }
  }
  if (next === STATE.LIVE) {
    if (!liveReady) {
      return {
        status: 409,
        code: 'LIVE_NOT_READY',
        message:
          '没有可用的实盘通道：先配置 OpenAPI 凭证，或装好并登录本机 longbridge CLI。',
      }
    }
    if (audienceKind === 'paper') {
      return {
        status: 409,
        code: 'PAPER_TOKEN',
        message:
          '当前 OpenAPI 凭证是模拟盘 token（lb_papertrading），不能切到实盘。' +
          '请先把实盘 accessToken 写入并封存，再切换模式。',
      }
    }
  }
  return null
}

export function modeOptionsFor(inputs) {
  return Object.values(STATE).map(mode => {
    const refusal = modeAvailabilityRefusal({ ...inputs, next: mode })
    const entry = inputs.paperOnly && inputs.allowBrokerPaperReadOnly && !inputs.allowBrokerPaperOrders && mode === STATE.BROKER_PAPER
      ? { mode, readOnly: true } : { mode }
    return refusal ? { ...entry, allowed: false, code: refusal.code, reason: refusal.message } : { ...entry, allowed: true }
  })
}

/** User confirmation and cancellation are checked again at transition time. */
export function modeSwitchRefusal({ confirm = '', aborted = false, ...inputs }) {
  if (aborted) return { status: 499, code: 'CANCELLED', message: '请求已取消。' }
  const refusal = modeAvailabilityRefusal(inputs)
  if (refusal?.code === 'PAPER_ONLY') return refusal
  if (inputs.next === STATE.LIVE && String(confirm) !== 'LIVE') {
    return { status: 400, code: 'CONFIRM_REQUIRED', message: '切到实盘要输入确认词 LIVE（大写）。' }
  }
  return refusal
}
