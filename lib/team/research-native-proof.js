import { researchNativeRoles, researchNativeRoute } from './research-native-adapter.js'
import { normalizeResearchModelOutput } from './research-model-transport.js'

const deny = () => { throw Object.assign(new Error('RESEARCH_NATIVE_PROTOCOL'), { code: 'RESEARCH_NATIVE_PROTOCOL' }) }
// Observed event vocabulary for the pinned SDK and single text-only turn.
const eventTypes = new Set(['agent/inbox/spliced', 'turn/start', 'step/start', 'system/message', 'user/message',
  'request/header', 'request/context', 'session/title', 'assistant/message', 'step/end', 'turn/end'])
const textOnly = (content, text) => Array.isArray(content) && content.length === 1 &&
  content[0]?.type === 'text' && content[0].text === text

// The installed SDK's wait receipt proves only quiescence. Prove the exact
// input, model route, committed assistant block and terminal for this role.
// The owner must still enforce bounded wire decoding, EOF and child exit.
export function proveResearchNativeTurn(events, role, messageId, symbols) {
  const spec = Object.hasOwn(researchNativeRoles, role) ? researchNativeRoles[role] : null
  if (!spec || typeof messageId !== 'string' || !messageId || !Array.isArray(events) || events.length > 64) deny()
  let seq = -1
  for (const event of events) {
    if (!Number.isSafeInteger(event?.seq) || event.seq <= seq || !eventTypes.has(event.type)) deny()
    seq = event.seq
  }
  const one = predicate => {
    const rows = events.filter(predicate)
    if (rows.length !== 1) deny()
    return rows[0]
  }
  const start = one(event => event.type === 'turn/start')
  const end = one(event => event.type === 'turn/end')
  const receipt = one(event => event.type === 'user/message' && event.data?.source?.kind !== 'runtime-context')
  const response = one(event => event.type.startsWith('assistant/'))
  const turn = start.data?.turn
  if (turn !== 1 || end.data?.turn !== turn || end.data?.reason?.kind !== 'completed' ||
      receipt.data?.id !== messageId || receipt.data.source?.kind !== 'user' || receipt.data.role !== 'user' ||
      receipt.surfaceOp !== 'append' || !textOnly(receipt.data.content, spec.prompt) ||
      !(start.seq < receipt.seq && receipt.seq < response.seq && response.seq < end.seq)) deny()
  const message = response.data?.message
  if (response.type !== 'assistant/message' || response.surfaceOp !== 'append' || response.data.turn !== turn ||
      response.data.step !== 1 || message?.role !== 'assistant' || typeof message.id !== 'string' || !message.id ||
      message.source?.kind !== 'model' || message.source.provider !== researchNativeRoute.provider ||
      message.source.model !== researchNativeRoute.model) deny()
  const text = message.content?.[0]?.text
  if (typeof text !== 'string' || Buffer.byteLength(text) > 4096 || !textOnly(message.content, text)) deny()
  const rows = response.data.stream
  if (!Array.isArray(rows) || rows.length < 4) deny()
  const begin = rows[0]?.chunk, block = rows.at(-2)?.chunk, finish = rows.at(-1)?.chunk
  if (begin?.type !== 'block-start' || begin.index !== 0 || begin.blockType !== 'text' ||
      block?.type !== 'block-end' || block.index !== 0 || !textOnly([block.block], text) ||
      finish?.type !== 'finish' || finish.reason?.kind !== 'stop' || Object.hasOwn(finish, 'replayState')) deny()
  let streamed = ''
  for (const row of rows.slice(1, -2)) {
    if (row?.type !== 'text-chunks' || row.index !== 0 || !Array.isArray(row.texts) || row.texts.length === 0 ||
        row.texts.some(delta => typeof delta !== 'string')) deny()
    streamed += row.texts.join('')
    if (Buffer.byteLength(streamed) > 4096) deny()
  }
  if (streamed !== text) deny()
  return normalizeResearchModelOutput(role, text, symbols)
}
