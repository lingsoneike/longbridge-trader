const NL = String.fromCharCode(10)

/** Why a quotes call with no credentials also failed its public fallback, plus
 *  where to put the missing keys. Kept as a pure formatter so the wording is
 *  pinned by a white-box test instead of drifting inside the composition root. */
export function credentialsHint(resolved) {
  return [
    '没有长桥 OpenAPI 凭证，公开行情兜底也拿不到数据。',
    ...((resolved && resolved.missing) || []).map((m) => `- ${m}`),
    '可用 lb_status 查看凭证状态；到 open.longbridge.com 申请后写入 %USERPROFILE% 下的 .longbridge/openapi.json（或配置 credentialsFile）。',
  ].join(NL)
}
