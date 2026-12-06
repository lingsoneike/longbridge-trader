import assert from 'node:assert/strict'
import { join } from 'node:path'
import { suite } from './_harness.mjs'
import { createBrokerPaperTransport } from '../../lib/team/broker-paper-transport.js'
import { createTeamPaperReview } from '../../lib/team/team-paper-review.js'
import { openBrokerPaperTrader } from '../../lib/team/broker-paper-trader.js'

const s = suite('paper-trader-isolation')
const at = Date.parse('2026-12-02T14:00:00+08:00')
const quote = { symbol: '2801.HK', lastMills: 20_700, exchangeAt: at }
const proposal = { decision: 'submit', symbol: quote.symbol, side: 'buy', quantity: 100, priceMills: 20_700 }
const text = value => ({ type: 'text-delta', index: 0, text: typeof value === 'string' ? value : JSON.stringify(value) })
const stop = { type: 'finish', reason: { kind: 'stop' } }
const limits = { symbols: [quote.symbol], sides: ['buy'], maxOrderCents: 210_000, maxTotalCents: 210_000, maxOrders: 1, expiresAt: at + 120_000 }
const ack = req => ({ authoritative: true, state: 'accepted', accountRef: req.accountRef, dispatchId: req.dispatchId, orderId: 'SIM-1' })
function setup({ generate = async function* () { yield text(proposal); yield stop }, dispatch = ack, lookup = () => null,
  decisionTimeoutMs = 500, transportTimeoutMs, reviewProposal } = {}) {
  let now = at
  const scope = { pipeline: 'PL000005', team: 'CR000004', accountRef: 'fixture-paper-account', scopeRevision: 'scope-version-one',
    venue: 'broker-paper', currency: 'HKD', paperOnly: true, enabled: true, symbols: [quote.symbol], privateToken: 'DO-NOT-SEND' }
  const calls = [], prompts = []
  const api = openBrokerPaperTrader(join(s.dir(), 'isolated.sqlite'), {
    llm: { stream: request => { prompts.push(request); return generate(request) } }, route: { provider: 'fixture', model: 'independent-model' },
    now: () => now, getScope: () => scope, dispatchPaper: (req, context) => { calls.push(req); return dispatch(req, context) }, lookupOutcome: lookup,
    decisionTimeoutMs, transportTimeoutMs, reviewProposal,
  })
  return { ...{ api, scope, calls, prompts }, advance: ms => { now += ms }, approve: (policy = limits) => api.approve(scope.pipeline, policy) }
}

s.test('the host mints the identity, gives the model only market data, and permits one paper dispatch', async () => {
  const f = setup()
  try {
    assert.throws(() => f.approve({ ...limits, accountRef: 'from-browser' }), { code: 'TRADER_SCOPE' })
    const run = f.approve()
    assert.deepEqual(Object.keys(run).sort(), ['expiresAt','runId','traderId'])
    assert.notEqual(run.runId, run.traderId)
    await assert.rejects(f.api.decide('cloned-chat-run', quote), { code: 'TRADER_STOPPED' })
    const response = await f.api.decide(run.runId, quote)
    assert.equal(response.state, 'accepted')
    assert.deepEqual(f.prompts[0].tools, [])
    assert.equal(f.prompts[0].sessionId, undefined)
    assert.deepEqual(JSON.parse(f.prompts[0].messages[0].content[0].text), { market: quote, sides: ['buy'] })
    assert.doesNotMatch(JSON.stringify(f.prompts), /CR000004|PL000005|DO-NOT-SEND|fixture-paper-account|scope-version-one/)
    assert.deepEqual(f.calls.map(x => [x.venue,x.accountRef,x.pipeline,x.symbol,x.timeInForce]), [
      ['broker-paper','fixture-paper-account','PL000005','2801.HK','day'],
    ])
    await assert.rejects(f.api.decide(run.runId, quote), { code: 'TRADER_STOPPED' })
    assert.equal(f.calls.length, 1)
  } finally { f.api.close() }
})

s.test('tool events, unknown fields, alternate symbol, partial stream and arbitrary provider errors cannot dispatch', async () => {
  for (const frames of [
    [{ type: 'tool-call-delta', name: 'lb_execute_ticket' },text(proposal),stop],
    [text({ ...proposal, role: 'trader', accountRef: 'from-model' }),stop],
    [text({ ...proposal, symbol: '700.HK' }),stop],
    [text(proposal)], [text(proposal),stop,text(proposal)], [text('x'.repeat(2049)),stop],
    [text(proposal),{ type: 'finish', reason: { kind: 'max-tokens' } }],
  ]) {
    const f = setup({ generate: async function* () { yield* frames } })
    try {
      await assert.rejects(f.api.decide(f.approve().runId, quote), { code: 'TRADER_OUTPUT' })
      assert.deepEqual(f.calls, [])
    } finally { f.api.close() }
  }
  const f = setup({ generate: () => { throw Object.assign(new Error('SENSITIVE_PROVIDER_DETAILS'), { code: 'TRADER_OUTPUT' }) } })
  try {
    await assert.rejects(f.api.decide(f.approve().runId, quote), err => err.code === 'TRADER_OUTPUT' && !err.message.includes('SENSITIVE'))
  } finally { f.api.close() }
})

s.test('hold consumes the run but no order; mode, timestamp and amount are checked server-side', async () => {
  const hold = setup({ generate: async function* () { yield text({ decision:'hold' }); yield stop } })
  try {
    const { runId } = hold.approve()
    await assert.rejects(hold.api.decide(runId, { ...quote, exchangeAt: at - 60_001 }), { code: 'TRADER_QUOTE' })
    assert.equal(hold.prompts.length, 0)
    assert.deepEqual(await hold.api.decide(runId, quote), { runId, state: 'hold' })
    assert.equal(hold.calls.length, 0)
    hold.scope.venue = 'live'
    assert.throws(() => hold.approve(), { code: 'TRADER_SCOPE' })
  } finally { hold.api.close() }
  const oversized = setup({ generate: async function* () { yield text({ ...proposal, quantity: 101, priceMills: 21_000 }); yield stop } })
  try {
    await assert.rejects(oversized.api.decide(oversized.approve().runId, quote), { code: 'DELEGATION_LIMIT' })
    assert.equal(oversized.calls.length, 0)
  } finally { oversized.api.close() }
})

s.test('revocation, account drift, expiry and stale quotes stop an in-flight model before dispatch', async () => {
  for (const cause of ['revoke', 'drift', 'expiry', 'quote']) {
    let release
    const barrier = new Promise(resolve => { release = resolve })
    const f = setup({ generate: async function* () { await barrier; yield text(proposal); yield stop } })
    try {
      const { runId } = f.approve()
      const result = f.api.decide(runId, quote)
      await assert.rejects(f.api.decide(runId, quote), { code: 'TRADER_BUSY' })
      if (cause === 'revoke') assert.equal(f.api.revoke(), true)
      if (cause === 'drift') f.scope.accountRef = 'new-paper-account'
      if (cause === 'expiry') f.advance(120_000)
      if (cause === 'quote') f.advance(60_001)
      release()
      await assert.rejects(result, { code: { revoke:'TRADER_STOPPED', drift:'DELEGATION_IDENTITY', expiry:'TRADER_STOPPED', quote:'TRADER_QUOTE' }[cause] })
      assert.deepEqual(f.calls, [])
    } finally { release(); f.api.close() }
  }
})

s.test('provider timeout and lost broker acknowledgment do not retry dispatch', async () => {
  let release
  const barrier = new Promise(resolve => { release = resolve })
  const stuck = setup({ decisionTimeoutMs: 10, generate: async function* () { await barrier; yield text(proposal); yield stop } })
  try {
    await assert.rejects(stuck.api.decide(stuck.approve().runId, quote), { code: 'TRADER_STOPPED' })
    assert.equal(stuck.prompts[0].signal.aborted, true)
    assert.equal(stuck.calls.length, 0)
  } finally { release(); stuck.api.close() }
  const uncertain = setup({ dispatch: () => { throw new Error('lost reply') }, lookup: ack })
  try {
    const run = uncertain.approve()
    const response = await uncertain.api.decide(run.runId, quote)
    assert.equal(response.state, 'unknown')
    await assert.rejects(uncertain.api.decide(run.runId, quote), { code: 'TRADER_STOPPED' })
    assert.throws(() => uncertain.approve(), { code: 'DELEGATION_RECONCILE' })
    assert.deepEqual(uncertain.api.pending(), [response.receipt])
    assert.equal((await uncertain.api.reconcile(response.receipt.dispatchId)).state, 'accepted')
    assert.equal(uncertain.calls.length, 1)
  } finally { uncertain.api.close() }
})

s.test('team review gates fake dispatch independently of execution grant', async () => {
  for (const outcome of ['approve','deny','forged','revoke']) {
    let f
    f = setup({reviewProposal: async ({runId,order}) => {
      const scope = Object.freeze({runId,pipeline:'PL000005',venue:'broker-paper',paperOnly:true})
      const trader = {id:'trader'}, reviewer = {id:'reviewer'}
      const roles = new Map([[trader,{role:'trader',active:true,scope}],[reviewer,{role:'reviewer',active:true,scope}]])
      const gate = createTeamPaperReview(actor => roles.get(actor))
      const handle = gate.record({scope,trader,reviewer:outcome === 'forged' ? {...reviewer} : reviewer,proposal:order,verdict:outcome === 'deny' ? 'deny' : 'approve'})
      if (outcome === 'revoke') f.api.revoke()
      return gate.consume(handle,scope,order)
    }})
    try {
      await assert.rejects(f.api.decide('no-execution-grant',quote),{code:'TRADER_STOPPED'})
      const run = f.approve()
      if (outcome === 'revoke') await assert.rejects(f.api.decide(run.runId,quote),{code:'TRADER_STOPPED'})
      else assert.equal((await f.api.decide(run.runId,quote)).state,outcome === 'approve' ? 'accepted' : 'review-denied')
      assert.equal(f.calls.length,outcome === 'approve' ? 1 : 0)
      await assert.rejects(f.api.decide(run.runId,quote),{code:'TRADER_STOPPED'})
    } finally { f.api.close() }
  }
})

s.test('review revoked during transport preparation cannot reach fake broker commit', async () => {
  let reviewActive = true
  let commits = 0
  const transport = createBrokerPaperTransport({
    async preparePaper(request) {
      reviewActive = false
      return {...request,signedRiskChecksPassed:true,fresh:true,locks:[],reconcile:{unresolved:0,checked:true,unknown:0}}
    },
    assertPaperScope: () => true,
    commitPaper: () => { commits++; assert.fail('fake broker commit must not be reached') },
    readPaperOrders: () => null,
  })
  const f = setup({reviewProposal: () => () => reviewActive, dispatch:transport.dispatchPaper})
  try {
    assert.equal((await f.api.decide(f.approve().runId,quote)).state,'rejected')
    assert.equal(f.calls.length,1)
    assert.equal(commits,0)
  } finally { f.api.close() }
})

await s.run()
