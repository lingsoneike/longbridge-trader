// Isolated child entry for the offline paper-team continuity acceptance.
// Each role runs in its own process and temporary root; only loopback HTTP is
// permitted. Denials are sticky, including when the scenario catches them.
// The result travels through a fixed file inside that temporary root.
import net from 'node:net'
import tls from 'node:tls'
import dns from 'node:dns'
import dgram from 'node:dgram'
import { syncBuiltinESMExports } from 'node:module'
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_RESULT_BYTES = 256 * 1024
const CRASH_FLAG = '--timed-research-crash'
const LOOPBACK = new Set(['127.0.0.1', '::1', '[::1]', 'localhost', '::ffff:127.0.0.1'])

export const networkGuard = { violations: 0, first: null }
export const cliGuard = { denials: 0 }
let installed = false

function denied(kind) {
  networkGuard.violations += 1
  if (networkGuard.first === null) networkGuard.first = kind
  const error = new Error('offline continuity network denied')
  error.code = 'CONTINUITY_NETWORK_DENIED'
  return error
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function localHost(host) {
  if (host === undefined || host === null || host === '') return true
  return typeof host === 'string' && LOOPBACK.has(host.toLowerCase())
}

function inspectOptions(first, second, kind) {
  if (typeof first === 'number') {
    if (!localHost(typeof second === 'string' ? second : 'localhost')) throw denied(kind)
    return
  }
  if (typeof first === 'string') throw denied(kind)
  if (!isRecord(first)) throw denied(kind)
  if (first.path !== undefined) throw denied(kind)
  if (!localHost(first.host ?? first.hostname)) throw denied(kind)
}

/** Install the loopback-only network guard. Idempotent; also usable from a preload. */
export function installNetworkGuard() {
  if (installed) return networkGuard
  installed = true
  process.on('exit', () => {
    if (networkGuard.violations > 0 || cliGuard.denials > 0) process.exitCode = 1
  })

  const originalConnect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (...args) {
    let first = args[0]
    if (Array.isArray(first)) first = first[0]
    inspectOptions(first, args[1], 'net.connect')
    return originalConnect.apply(this, args)
  }

  const originalTlsConnect = tls.connect
  tls.connect = function (...args) {
    let first = args[0]
    if (Array.isArray(first)) first = first[0]
    inspectOptions(first, args[1], 'tls.connect')
    return originalTlsConnect.apply(this, args)
  }

  const dnsNames = ['lookup', 'lookupService', 'resolve', 'resolve4', 'resolve6', 'resolveAny',
    'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt']
  for (const name of dnsNames) {
    if (typeof dns[name] !== 'function') continue
    const original = dns[name]
    dns[name] = function (hostname, ...rest) {
      if (!localHost(typeof hostname === 'string' ? hostname : String(hostname))) {
        const error = denied(`dns.${name}`)
        const callback = rest[rest.length - 1]
        if (typeof callback === 'function') {
          process.nextTick(() => callback(error))
          return undefined
        }
        throw error
      }
      return original.call(this, hostname, ...rest)
    }
  }

  if (dns.promises) {
    for (const name of dnsNames) {
      if (typeof dns.promises[name] !== 'function') continue
      const original = dns.promises[name]
      dns.promises[name] = function (hostname, ...rest) {
        if (!localHost(typeof hostname === 'string' ? hostname : String(hostname))) return Promise.reject(denied(`dns.${name}`))
        return original.call(this, hostname, ...rest)
      }
    }
  }

  dgram.createSocket = function () { throw denied('dgram.createSocket') }
  syncBuiltinESMExports()
  return networkGuard
}

/** Replace the fake CLI runner with a hard refusal so order execute/confirm/cancel cannot write. */
export async function disableCliWrites() {
  const { setCliExec } = await import('../../lib/cli.js')
  setCliExec(() => {
    cliGuard.denials += 1
    const error = new Error('offline continuity CLI denied')
    error.code = 'CONTINUITY_CLI_DENIED'
    throw error
  })
}

function fixed(category) {
  const error = new Error('continuity child failure')
  error.continuityCategory = category
  return error
}

function input() {
  if (process.argv.length !== 4) throw fixed('ARGS')
  const role = process.argv[2]
  if (role !== 'pilot' && role !== 'research') throw fixed('ARGS')
  const temp = process.env.TEMP
  if (typeof temp !== 'string' || temp.length === 0) throw fixed('ENV')
  const expected = resolve(join(temp, 'result.json'))
  const actual = resolve(process.argv[3])
  if (actual !== expected) throw fixed('ARGS')
  return { role, resultPath: actual }
}

function report(role, error) {
  let category = 'RUN_FAILED'
  if (error && typeof error.continuityCategory === 'string') category = error.continuityCategory
  else if ((error && error.code === 'CONTINUITY_NETWORK_DENIED') || networkGuard.violations > 0) category = 'NETWORK_DENIED'
  else if ((error && error.code === 'CONTINUITY_CLI_DENIED') || cliGuard.denials > 0) category = 'CLI_DENIED'
  try {
    process.stderr.write(`continuity child failed role=${role ?? 'unknown'} category=${category}\n`)
  } catch {
    // Diagnostics are fixed and best-effort; the parent only observes exit status.
  }
  process.exitCode = 1
}

function wrapBrokerWrites(trade) {
  let calls = 0
  if (!trade || typeof trade !== 'object') return () => calls
  for (const name of ['submitOrder', 'cancelOrder', 'replaceOrder', 'confirmOrder', 'executeOrder', 'amendOrder']) {
    const original = typeof trade[name] === 'function' ? trade[name].bind(trade) : null
    trade[name] = (...args) => {
      calls += 1
      if (original) return original(...args)
      const error = new Error('offline broker write denied')
      error.code = 'CONTINUITY_BROKER_WRITE_DENIED'
      throw error
    }
  }
  return () => calls
}

async function runCrashFixture() {
  installNetworkGuard()
  process.env.PATH = ''
  let fake = null
  let writeCalls = () => 0
  try {
    await import('./_env.mjs')
    const timed = await import('./_timed-research.mjs')
    fake = timed.fake
    writeCalls = wrapBrokerWrites(fake.contexts && fake.contexts.trade)
    await disableCliWrites()
    process.on('exit', () => {
      const submitted = fake && fake.state && Array.isArray(fake.state.submitted) ? fake.state.submitted.length : 0
      const cancelled = fake && fake.state && Array.isArray(fake.state.cancelled) ? fake.state.cancelled.length : 0
      if (networkGuard.violations > 0 || cliGuard.denials > 0 || writeCalls() > 0 || submitted > 0 || cancelled > 0) process.exitCode = 1
    })
    const target = fileURLToPath(new URL('./timed-research.mjs', import.meta.url))
    process.argv = [process.argv[0], target, '--crash-during-research']
    await import(new URL('./timed-research.mjs', import.meta.url).href)
  } catch {
    process.exitCode = 1
  }
}

async function runScenario(job) {
  installNetworkGuard()
  process.env.PATH = ''
  await import('./_env.mjs')
  await disableCliWrites()
  if (networkGuard.violations > 0) throw fixed('NETWORK_DENIED')
  if (cliGuard.denials > 0) throw fixed('CLI_DENIED')
  let mod
  try {
    mod = await import(new URL(`./_continuity-${job.role}.mjs`, import.meta.url).href)
  } catch (error) {
    throw fixed(error && error.code === 'CONTINUITY_NETWORK_DENIED' ? 'NETWORK_DENIED' : 'MODULE_LOAD')
  }
  if (typeof mod.run !== 'function') throw fixed('BAD_MODULE')
  if (networkGuard.violations > 0) throw fixed('NETWORK_DENIED')
  if (cliGuard.denials > 0) throw fixed('CLI_DENIED')
  await disableCliWrites()
  let value
  try {
    value = await mod.run()
  } catch (error) {
    if ((error && error.code === 'CONTINUITY_NETWORK_DENIED') || networkGuard.violations > 0) throw fixed('NETWORK_DENIED')
    if ((error && error.code === 'CONTINUITY_CLI_DENIED') || cliGuard.denials > 0) throw fixed('CLI_DENIED')
    throw fixed('RUN_FAILED')
  }
  if (networkGuard.violations > 0) throw fixed('NETWORK_DENIED')
  if (cliGuard.denials > 0) throw fixed('CLI_DENIED')
  if (!isRecord(value)) throw fixed('BAD_RESULT')
  let text
  try {
    text = JSON.stringify(value)
  } catch {
    throw fixed('BAD_RESULT')
  }
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_RESULT_BYTES) throw fixed('BAD_RESULT')
  try {
    writeFileSync(job.resultPath, text, { flag: 'wx' })
  } catch {
    throw fixed('RESULT_WRITE')
  }
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === CRASH_FLAG) {
    await runCrashFixture()
    return
  }
  let job = null
  try {
    job = input()
    await runScenario(job)
  } catch (error) {
    report(job && job.role, error)
  }
}

const here = resolve(fileURLToPath(import.meta.url))
const entry = typeof process.argv[1] === 'string' ? resolve(process.argv[1]) : ''
const direct = process.platform === 'win32' ? entry.toLowerCase() === here.toLowerCase() : entry === here
if (direct) {
  try {
    await main()
  } catch {
    report(null, fixed('RUN_FAILED'))
  }
}
