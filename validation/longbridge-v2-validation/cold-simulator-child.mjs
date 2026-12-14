// No parent module cache, signing key, actor, model runtime or broker authority.
// Reconcile an isolated copy so the warm restart still sees the original loss.
import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { boot, cleanup, home } from './longbridge-trader/test/blackbox/_env.mjs'
import { fakeToken, installFakeBroker } from './longbridge-trader/test/blackbox/_fake.mjs'
import { createTicket, listTickets } from './longbridge-trader/lib/tickets.js'
import { simulatorHarness } from './native-simulator-lifecycle.mjs'

const fake = installFakeBroker({ now: () => Date.now() })
let app, simulator
try {
  const { parent, root, mode, pipeline, now, hidden, orders } = JSON.parse(readFileSync(0, 'utf8'))
  assert.notEqual(process.pid, parent)
  assert.equal(dirname(root), tmpdir())
  assert.ok(basename(root).startsWith(`lbt-blackbox-${parent}-`))
  assert.ok(['paper', 'broker-paper'].includes(mode))
  const tag = `${mode}-native-`
  for (const file of readdirSync(root, { withFileTypes: true })) {
    if (file.isFile() && file.name.startsWith(tag)) copyFileSync(join(root, file.name), join(home(), file.name))
  }
  const config = { paperOnly: true, allowBrokerPaperReadOnly: true, paperCredentialsFile: join(home(), 'fixture-paper.json') }
  for (const name of ['state', 'crews', 'pipelines', 'paper']) config[`${name}File`] = join(home(), `${tag}${name}.json`)
  writeFileSync(config.paperCredentialsFile, JSON.stringify({ appKey: 'fixture-paper', appSecret: 'fixture-secret', accessToken: fakeToken('paper') }))
  const saved = JSON.parse(readFileSync(config.stateFile, 'utf8'))
  const old = mode === 'paper' ? JSON.parse(readFileSync(config.paperFile, 'utf8')).orders[0].ticketId : hidden.slice(4)
  assert.equal(saved.tickets.find(t => t.id === old)?.status, mode === 'paper' ? 'used' : 'unconfirmed')
  const sequence = saved.ticketSequence
  assert.ok(Number.isSafeInteger(sequence) && saved.tickets.every(t => Number(t.id.slice(1)) <= sequence))
  fake.state.orders.push(...orders)
  simulator = simulatorHarness(fake, { now, hidden, sequence })
  simulator.configure(config, pipeline, mode)
  app = await boot(config)
  assert.deepEqual(listTickets(), [])
  async function data(promise) {
    const response = await promise
    assert.equal(response.status, 200, response.text)
    return response.json.data
  }
  await simulator.afterRestart({ app, config, mode, pipeline, data, prefix: '/api/longbridge-trader' })
  assert.deepEqual(listTickets(), [], 'reconciliation must not re-sign old tickets')
  const next = createTicket({ mode, pipeline, role: 'fixture', thesis: 'Cold sequence check only',
    fields: { symbol: '700.HK', side: 'Buy', quantity: 100, orderType: 'LO', price: 408 } })
  assert.equal(next.status, 'proposed')
  const number = Number(next.id.slice(1))
  assert.ok(Number.isSafeInteger(number) && number > sequence, `${next.id} did not advance safely beyond ${sequence}`)
  await app.stop()
  await app.close()
  app = null
  simulator.assertNoDeniedWrites()
  assert.deepEqual(fake.state.submitted, [])
  assert.deepEqual(fake.state.cancelled, [])
  const outcome = mode === 'paper' ? 'one ledger fill' : 'unknown -> accepted -> filled'
  console.log(`PASS: ${mode} cold process ${process.pid}; ${outcome}, zero broker writes, no restored tickets; ${old} -> ${next.id}`)
} finally {
  if (app) { await app.stop(); await app.close() }
  simulator?.restore()
  fake.restore()
  cleanup()
}
