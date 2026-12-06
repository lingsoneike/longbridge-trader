// Exercise local-paper Pilot quote fallback through real tool/HTTP paths, with fake transports only.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { suite } from '../unit/_harness.mjs'
import { boot, home, cleanup } from './_env.mjs'
import { fakeToken, installFakeBroker } from './_fake.mjs'
import { normalizeTeamSpec } from '../../lib/team/spec.js'

const originalNow = Date.now
const originalFetch = globalThis.fetch
let time = Date.parse('2026-11-30T15:00:00+08:00')
let sdkTime = time - 60_001
let publicTime = '20261130144500' // Exchange wall clock, initially 15 minutes stale.
let publicFetches = 0
Date.now = () => time
const fake = installFakeBroker({ now: () => sdkTime })
const credentialsFile = join(home(), 'fake-quotes.json')
writeFileSync(credentialsFile, JSON.stringify({ appKey: 'fake-key', appSecret: 'fake-secret', accessToken: fakeToken('live') }))
const raw = {
  apiVersion: 'team/v2', kind: 'TradingTeam', metadata: { pipeline: 'PL000001', generation: 1 },
  spec: {
    mode: 'paper', pool: 'short', currency: 'HKD', capital: 60000, symbols: ['9988.HK'],
    schedule: { timezone: 'Asia/Hong_Kong', everyMinutes: 30, pilotUntil: '2026-12-02T16:00:00+08:00' },
    runtime: { requireCycle: true, leaseSeconds: 300 },
    risk: { maxOrderNotional: 10000, maxDailyNotional: 20000, maxOrdersPerDay: 2, maxOrdersPerCycle: 1, maxMarketDataAgeMs: 60000, minThesisChars: 40, minEvidence: 1 },
  },
}
const spec = normalizeTeamSpec(raw)
let app
try {
  globalThis.fetch = async (input, init) => {
    const url = new URL(input)
    if (url.hostname === '127.0.0.1') return originalFetch(input, init)
    assert.equal(url.href, 'https://qt.gtimg.cn/q=hk09988')
    publicFetches += 1
    const fields = Array(35).fill('')
    fields[3] = '89.00' // Deliberately different from the CLI/SDK price.
    fields[30] = publicTime
    return new Response(`v_hk09988="${fields.join('~')}";`)
  }
  app = await boot({
    mode: 'paper', paperOnly: true, toolExposure: 'custom', toolsets: { intel: true, trade: true },
    credentialsFile, stateFile: join(home(), 'cli-quote-state.json'), teamPilotSpecs: [raw],
    useCli: true, cliPath: 'fixture-cli', publicQuotes: true, verifyEvidence: false, watchdogEnabled: false,
  })
  const action = async (body) => {
    const res = await app.call('/api/longbridge-trader/action', { method: 'POST', body })
    assert.equal(res.status, 200, res.text)
    return res.json.data
  }
  const tool = (name, args) => app.tools.get(name).execute(args, {})
  const s = suite('blackbox-team-cli-quote')
  s.test('fetch-only CLI and delayed feeds cannot burn tickets; fresh SDK and public fallback fill locally', async () => {
    await action({ action: 'pipeline-create', pipeline: { name: 'pilot', theme: 'pilot', pool: 'short', capital: 60000, currency: 'HKD', symbols: ['9988.HK'], markets: ['HK'] } })
    const opened = await action({ action: 'crew-open', pipeline: spec.pipeline })
    const crew = opened.brief.match(/crew="([A-F0-9]+)"/)?.[1]
    assert.ok(crew)
    await action({ action: 'team-pilot-activate', pipeline: spec.pipeline, confirm: 'ACTIVATE_PAPER', digest: spec.digest })
    const { cycle } = await action({ action: 'team-cycle-start', pipeline: spec.pipeline, digest: spec.digest })
    await tool('lb_evidence', { action: 'add', symbol: '9988.HK', crew, url: 'https://www.hkexnews.hk/listedco/listconews/sehk/2026/1120/2026112000001.pdf', title: '测试用公司公告', summary: '合成测试资料', direction: 'neutral', publishedAt: new Date(time).toISOString() })
    const reviewedTicket = async (side) => {
      const proposal = await tool('lb_propose', {
        role: 'short', pipeline: spec.pipeline, crew, symbol: '9988.HK', side, quantity: 100, orderType: 'MO',
        thesis: '这是固定行情与虚构公告的测试，仅验证时间戳或新鲜度不合格时拒绝以及本地重试，不表示任何真实投资判断。',
        confidence: 0.75, evidenceIds: ['E000001'],
        ...(side === 'buy' ? { targetPrice: 100, stopPrice: 84 } : { targetPrice: 84, stopPrice: 100 }),
      })
      const ticketId = String(proposal).match(/提案 (T\d+) 已创建/)?.[1]
      assert.ok(ticketId, String(proposal))
      await tool('lb_review', { ticketId, crew })
      return ticketId
    }
    const ticketId = await reviewedTicket('buy')
    let sdkCalls = 0
    const sdkQuote = fake.contexts.quote.quote
    fake.contexts.quote.quote = (...args) => { sdkCalls += 1; return sdkQuote(...args) }
    publicFetches = 0
    await assert.rejects(() => tool('lb_execute_ticket', { ticketId, crew }), { code: 'TEAM_QUOTE' })
    assert.equal(sdkCalls, 1)
    assert.equal(publicFetches, 1)
    const refused = await app.call('/api/longbridge-trader/snapshot')
    assert.equal(refused.status, 200, refused.text)
    assert.deepEqual(refused.json.data.account.positions, [])
    assert.equal(refused.json.data.teamPilots[0].unresolved, 0)
    assert.equal(fake.state.submitted.length, 0)

    sdkTime = time
    sdkCalls = publicFetches = 0
    const filled = await tool('lb_execute_ticket', { ticketId, crew })
    assert.match(String(filled), /模拟成交：买入 9988.HK 100/)
    assert.equal(sdkCalls, 1)
    assert.equal(publicFetches, 0)
    const snapshot = await app.call('/api/longbridge-trader/snapshot')
    assert.equal(snapshot.status, 200, snapshot.text)
    assert.ok(snapshot.json.data.account.positions.some(row => row.symbol === '9988.HK' && Number(row.quantity) === 100))
    assert.equal(snapshot.json.data.teamPilots[0].unresolved, 0)
    assert.equal(fake.state.submitted.length, 0)
    const done = await action({ action: 'team-cycle-finish', pipeline: spec.pipeline, fence: cycle.fence })
    assert.equal(done.cycle.reason, 'intents-recorded')

    time = Date.parse('2026-11-30T15:30:00+08:00')
    const next = await action({ action: 'team-cycle-start', pipeline: spec.pipeline, digest: spec.digest })
    const sellId = await reviewedTicket('sell')
    fake.state.failures.quote = new Error('fixture SDK quote unavailable')
    publicTime = '20261130152959'
    sdkCalls = publicFetches = 0
    const closed = await tool('lb_execute_ticket', { ticketId: sellId, crew })
    // 89.00 minus 5 bps, rounded to the HK tick. Not CLI's fetch-only 88.15.
    assert.match(String(closed), /模拟成交：卖出 9988\.HK 100 @ 88\.950/)
    assert.equal(sdkCalls, 1)
    assert.equal(publicFetches, 1)
    const final = await app.call('/api/longbridge-trader/snapshot')
    assert.equal(final.status, 200, final.text)
    assert.deepEqual(final.json.data.account.positions, [])
    assert.equal(final.json.data.teamPilots[0].unresolved, 0)
    assert.equal(fake.state.submitted.length, 0)
    const end = await action({ action: 'team-cycle-finish', pipeline: spec.pipeline, fence: next.cycle.fence })
    assert.equal(end.cycle.reason, 'intents-recorded')
  })
  await s.run()
} finally {
  try { if (app) { await app.stop(); await app.close() } } finally {
    fake.restore()
    globalThis.fetch = originalFetch
    Date.now = originalNow
    cleanup()
  }
}
