/**
 * Low-confidence proposals in live mode become shadow tickets instead of an
 * error: the idea is still recorded, scored and fed back into the model, but it
 * can never reach a broker. Without a paper account it lands in the local book.
 */

export function proposalShadow(deps = {}) {
  const { resolved, mode, minConfidence, fallbackConfidence, paperCredentials } = deps
  if (!resolved || resolved.ok) return null
  const tooLow = resolved.code === 'CONFIDENCE_TOO_LOW' || resolved.code === 'CONFIDENCE_UNSUPPORTED'
  const effective = Number(resolved.effective ?? fallbackConfidence)
  const canShadow = mode === 'live' && tooLow && Number.isFinite(effective) && effective > 0
  if (!canShadow) return null

  const why = resolved.code === 'CONFIDENCE_TOO_LOW' ? '低于下限' : '证据撑不到下限'
  const percent = (effective * 100).toFixed(0)
  const floor = (Number(minConfidence) * 100).toFixed(0)

  return (async () => {
    const paper = typeof paperCredentials === 'function' ? await paperCredentials() : null
    if (paper) {
      return {
        book: 'broker-paper',
        note:
          `实盘模式下置信度 ${percent}% ${why}（下限 ${floor}%），` +
          '不拒单，转为长桥模拟盘影子单：审核后在长桥 paper 账户执行，不需要 confirm、不占实盘额度，结果照样回灌置信度模型。',
      }
    }
    return {
      book: 'paper',
      note:
        `实盘模式下置信度 ${percent}% ${why}（下限 ${floor}%），` +
        '不拒单，转为本地模拟盘影子单：只进模拟账本、不碰券商，结果照样回灌置信度模型。' +
        '（未配置 paperCredentialsFile，且当前凭证不是长桥 paper token，因此无法提交到长桥模拟账户。）',
    }
  })()
}
