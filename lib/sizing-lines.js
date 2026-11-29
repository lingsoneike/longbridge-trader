// One compact sizing block; never changes the risk verdict, only explains size.
import { money } from './format.js'

export function sizingLines(plan, sizing, equity, currency) {
  if (!sizing?.ok) return ['量化交叉验证：输入不足，跳过凯利校验。']
  const pctText = (v) => `${(Number(v) * 100).toFixed(1)}%`
  const q = (v) => Number(v).toFixed(2)
  const verdict = {
    'negative-edge': '负期望：按这组胜率/盈亏比，数学上不占优',
    oversized: '偏大：超过建议名义的 1.5 倍',
    undersized: '偏小：不到建议名义的 0.5 倍',
    aligned: '同量级：在建议名义的 0.5~1.5 倍内',
    'unknown-equity': '账户权益未知，只给比例不给金额',
  }[sizing.verdict] || sizing.verdict
  return [
    `量化交叉验证：胜率假设 ${pctText(sizing.p)}（来自生效置信度）· 盈亏比 ${q(sizing.b)}` +
      ` · 盈亏平衡胜率 ${pctText(sizing.breakevenWinRate)} · 期望 ${sizing.edge >= 0 ? '+' : ''}${q(sizing.edge)}R` +
      `（按${plan.source}）`,
    `凯利：全仓 ${pctText(sizing.raw)} / 半凯利 ${pctText(sizing.half)} / 建议上限 ${pctText(sizing.recommendedFraction)}` +
      (sizing.suggestedNotional === null
        ? '；账户权益未读取，无法给建议金额'
        : `；按权益 ${money(equity, currency)} 建议名义 ${money(sizing.suggestedNotional, currency)}` +
          `，本单 ${money(sizing.orderNotional, currency)}（${q(sizing.ratio)}×，${verdict}）`),
    `止损 ${pctText(plan.riskPct)} 时最大亏损 ${sizing.maxLossAtStop === null ? '—' : money(sizing.maxLossAtStop, currency)}` +
      `；${sizing.caveat}`,
  ]
}
