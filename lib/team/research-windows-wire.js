import { validateResearchModelConfig, validateResearchModelContext } from './research-model-transport.js'

// The outer supervisor transport is not SDK stdin. Before any Boot capsule the
// Host sends exactly one keyless Challenge and must receive exactly one Proof
// through the supervisor; the bytes are opaque here (freshness/round comparison
// is the Host pipe's duty). Only then may a validated Boot capsule enter the
// broker, and only the broker's private Node IPC carries it to the SDK plugin.
// SDK request/response bytes have separate frame types. The v1 protocol (Boot
// without Challenge/Proof) is rejected; there is no negotiation or downgrade.
export const researchWireType = Object.freeze({
  boot: 0x01, request: 0x02, finish: 0x03, cancel: 0x04, challenge: 0x05,
  ready: 0x81, output: 0x82, end: 0x83, clean: 0x84, proof: 0x85,
})
export const researchWireDirection = Object.freeze({ hostInput: 'host-input', brokerOutput: 'broker-output', supervisorOutput: 'supervisor-output' })
const T = researchWireType, D = researchWireDirection
// Fixed-length pre-Boot frames: exactly these sizes, once per direction.
export const researchChallengeBytes = Object.freeze(96)
export const researchProofBytes = Object.freeze(64)
const limits = new Map([[T.boot, 24 * 1024], [T.request, 16 * 1024], [T.output, 64 * 1024],
  [T.finish, 0], [T.cancel, 0], [T.ready, 0], [T.end, 0], [T.clean, 0]])
const fixed = new Map([[T.challenge, researchChallengeBytes], [T.proof, researchProofBytes]])
const headerBytes = 5
const sdkRequestCount = 5
const maxOutputBytes = 256 * 1024
const maxOutputFrames = 512
const invalid = () => Object.assign(new Error('RESEARCH_WINDOWS_WIRE'), { code: 'RESEARCH_WINDOWS_WIRE' })
export const researchWireBootSchema = Object.freeze('longbridge-windows-bootstrap-v2')
const bootSchema = researchWireBootSchema

function makeBoot(context, config) {
  return Object.freeze({ schema: bootSchema, context: validateResearchModelContext(context), config: validateResearchModelConfig(config) })
}

export function encodeResearchWireBoot(context, config) {
  let body
  try {
    body = Buffer.from(JSON.stringify(makeBoot(context, config)))
    return encodeResearchWireFrame(D.hostInput, T.boot, body)
  } catch { throw invalid() } finally { body?.fill(0) }
}

export function decodeResearchWireBoot(body) {
  let canonical
  try {
    if (!Buffer.isBuffer(body)) throw invalid()
    header(D.hostInput, T.boot, body.length)
    const wire = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body))
    if (wire?.schema !== bootSchema) throw invalid()
    const boot = makeBoot(wire.context, wire.config)
    canonical = Buffer.from(JSON.stringify(boot))
    // Enforce one encoding, rejecting extra/duplicate fields, BOM or repaired UTF-8.
    if (!canonical.equals(body)) throw invalid()
    return boot
  } catch { throw invalid() } finally { canonical?.fill(0) }
}

function header(direction, type, size) {
  if (fixed.has(type)) {
    if (size !== fixed.get(type) || !(direction === D.hostInput ? type === T.challenge
      : (direction === D.brokerOutput || direction === D.supervisorOutput) && type === T.proof)) throw invalid()
    return
  }
  const max = limits.get(type)
  if (!Number.isSafeInteger(size) || size < 0 || max === undefined || size > max || (max > 0 && size === 0) ||
      (direction === D.hostInput ? type >= T.ready : direction === D.brokerOutput ? type < T.ready || type === T.clean :
        direction === D.supervisorOutput ? type < T.ready : true)) throw invalid()
}

export function encodeResearchWireFrame(direction, type, body = Buffer.alloc(0)) {
  if (!Buffer.isBuffer(body)) throw invalid()
  header(direction, type, body.length)
  const encoded = Buffer.alloc(headerBytes + body.length)
  encoded[0] = type
  encoded.writeUInt32BE(body.length, 1)
  body.copy(encoded, headerBytes)
  return encoded
}

// Bounded per direction before any payload allocation; at most the body of
// one incomplete frame is retained by the decoder. End-of-stream never implies
// success; callers also need the terminal state and the supervisor receipt.
export async function* readResearchWireFrames(direction, chunks) {
  const incoming = direction === D.hostInput
  if (!incoming && direction !== D.brokerOutput && direction !== D.supervisorOutput) throw invalid()
  // The pre-Boot frames have their own fixed budget; original frame budgets are unchanged.
  const maxCount = incoming ? 2 + sdkRequestCount + 2 : maxOutputFrames + 4
  const maxBytes = incoming ? (24 + sdkRequestCount * 16) * 1024 + researchChallengeBytes : maxOutputBytes + researchProofBytes
  const prefix = Buffer.alloc(headerBytes)
  let fill = 0, used = 0, type, body, count = 0, bytes = 0
  try {
    for await (const chunk of chunks) {
      if (!Buffer.isBuffer(chunk)) throw invalid()
      for (let offset = 0; offset < chunk.length;) {
        if (!body) {
          const take = Math.min(headerBytes - fill, chunk.length - offset)
          chunk.copy(prefix, fill, offset, offset + take)
          offset += take
          fill += take
          if (fill !== headerBytes) continue
          type = prefix[0]
          const size = prefix.readUInt32BE(1)
          header(direction, type, size)
          if (++count > maxCount || (bytes += size) > maxBytes) throw invalid()
          fill = 0
          if (size === 0) { yield { type, body: Buffer.alloc(0) }; continue }
          body = Buffer.alloc(size)
          used = 0
        }
        const take = Math.min(body.length - used, chunk.length - offset)
        chunk.copy(body, used, offset, offset + take)
        offset += take
        used += take
        if (used === body.length) {
          const payload = body
          body = undefined
          yield { type, body: payload }
        }
      }
    }
    if (fill || body) throw invalid()
  } catch { throw invalid() }
  finally { if (type === T.boot) body?.fill(0) }
}

// Apply frames in their wire order, before forwarding them. A child may never
// self-assert clean process-tree shutdown. Finish and Cancel are not EOF; cancel
// (and every malformed transition) seals the attempt without a successful result.
export function createResearchWireGate({ allowSupervisorClean = false } = {}) {
  if (typeof allowSupervisorClean !== 'boolean') throw invalid()
  let challenge = false, proof = false, boot = false, ready = false, finish = false, end = false, clean = false, rejected = false
  let requests = 0, outputFrames = 0, outputBytes = 0
  return Object.freeze({
    accept(direction, type, size) {
      try {
        header(direction, type, size)
        if (rejected || clean || (end && type !== T.clean && type !== T.cancel)) throw invalid()
        switch (type) {
          case T.challenge: if (challenge || proof || boot) throw invalid(); challenge = true; break
          case T.proof: if (!challenge || proof || boot) throw invalid(); proof = true; break
          case T.boot: if (!proof || boot) throw invalid(); boot = true; break
          case T.ready: if (!boot || ready) throw invalid(); ready = true; break
          case T.request: if (!ready || finish || ++requests > sdkRequestCount) throw invalid(); break
          case T.output:
            if (!ready || !requests || ++outputFrames > maxOutputFrames || (outputBytes += size) > maxOutputBytes) throw invalid()
            break
          case T.finish: if (!ready || finish || requests !== sdkRequestCount) throw invalid(); finish = true; break
          case T.end: if (!finish || !outputFrames) throw invalid(); end = true; break
          case T.clean: if (!allowSupervisorClean || !end) throw invalid(); clean = true; break
          case T.cancel: rejected = true; break
          default: throw invalid()
        }
      } catch { rejected = true; throw invalid() }
    },
    requireComplete() {
      if (rejected || (allowSupervisorClean ? !clean : !end)) { rejected = true; throw invalid() }
    },
  })
}
