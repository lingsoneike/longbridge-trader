// Exercise the shipped teamctl CLI. These fixtures never touch a DSH profile.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPipeline, updatePipeline } from '../../lib/pipelines.js'
import { suite } from '../unit/_harness.mjs'

const cwd = fileURLToPath(new URL('../../', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'lbt-team-handoff-'))
const specPath = join(dir, 'spec.json')
const pipelinesPath = join(dir, 'pipelines.json')
const s = suite('blackbox-team-handoff')

function fixture({ configureSymbols = true, overlap = false } = {}) {
  const state = { seq: 0, items: [] }
  const created = createPipeline(state, { theme: 'v2 test', pool: 'short', currency: 'HKD', capital: 60000 })
  assert.equal(created.ok, true)
  const pipeline = created.pipeline.id
  if (configureSymbols) assert.equal(updatePipeline(state, pipeline, { symbols: ['9988.HK'] }).ok, true)
  if (overlap) {
    const other = createPipeline(state, { theme: 'overlap', pool: 'short', currency: 'HKD', capital: 60000 })
    assert.equal(other.ok, true)
    assert.equal(updatePipeline(state, other.pipeline.id, { symbols: ['9988.HK'] }).ok, true)
  }
  const raw = JSON.parse(readFileSync(join(cwd, 'teams/example.cycle.paper.json'), 'utf8'))
  raw.metadata.pipeline = pipeline
  raw.spec.symbols = ['9988.HK']
  raw.spec.schedule.pilotUntil = new Date(Date.now() + 86400000).toISOString()
  Object.assign(raw.spec.risk, { maxOrderNotional: 10000, maxDailyNotional: 20000, maxOrdersPerDay: 2 })
  writeFileSync(specPath, JSON.stringify(raw))
  writeFileSync(pipelinesPath, JSON.stringify(state))
}

function cli(command) {
  const result = spawnSync(process.execPath, [
    'scripts/teamctl.mjs', command, '--spec', specPath, '--pipelines', pipelinesPath,
  ], {
    cwd, encoding: 'utf8', timeout: 10000,
    env: { ...process.env, HOME: dir, USERPROFILE: dir, DSH_HOME: dir },
  })
  if (result.error) throw result.error
  return result
}

function success(command) {
  const result = cli(command)
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

s.test('an operator-shaped pipeline preflight does not authorize or provision a schedule', () => {
  fixture()
  const specBytes = readFileSync(specPath)
  const pipelinesBytes = readFileSync(pipelinesPath)
  const plan = success('plan')
  assert.equal(plan.writes, false)
  assert.equal(plan.mode, 'paper')
  assert.equal(plan.action, 'review-in-panel')
  assert.equal(plan.spec.runtime.requireCycle, true)
  assert.equal(plan.provisioner.status, 'blocked')
  assert.ok(plan.requires.includes('panel-activation'))

  const handoff = success('handoff')
  assert.equal(handoff.state, 'blocked')
  assert.equal(handoff.executed, false)
  assert.equal(handoff.digest, plan.spec.digest)
  assert.deepEqual(handoff.requires, ['host-schedule-discovery', 'trusted-role-identity', 'human-approval'])
  assert.deepEqual(success('handoff'), handoff)
  assert.deepEqual(readFileSync(specPath), specBytes)
  assert.deepEqual(readFileSync(pipelinesPath), pipelinesBytes)
  assert.deepEqual(readdirSync(dir).sort(), ['pipelines.json', 'spec.json'])
})

s.test('a new pipeline without its whitelist cannot pass preflight', () => {
  fixture({ configureSymbols: false })
  const result = cli('plan')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /白名单与 spec 不一致/)
})

s.test('a second enabled pipeline sharing the symbol blocks deployment handoff', () => {
  fixture({ overlap: true })
  const result = cli('handoff')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /与其他启用管线重叠/)
})

try {
  await s.run()
} finally {
  rmSync(dir, { recursive: true, force: true })
}
