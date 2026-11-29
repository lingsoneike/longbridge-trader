import assert from 'node:assert/strict'
import { suite } from './_harness.mjs'
import { createCorporateAction } from '../../lib/tools/corporate-action.js'

const s = suite('tool-corporate-action')

function harness({ mode = 'paper', holders = {}, crews = {}, split = { ok: true }, dividend = { ok: true } } = {}) {
  const audits = []
  const applied = []
  const paper = {
    state: { positions: holders.positions || {}, shorts: holders.shorts || {} },
    applySplit(symbol, opts) {
      applied.push(['split', symbol, opts])
      return { ...split, adjustment: { kind: 'split' }, message: split.ok === false ? split.message : `${symbol} 已按 ${opts.ratio} 拆股` }
    },
    applyDividend(symbol, opts) {
      applied.push(['dividend', symbol, opts])
      return { ...dividend, adjustment: { kind: 'dividend' }, message: dividend.ok === false ? dividend.message : `${symbol} 已派息 ${opts.perShare}` }
    },
  }
  const execute = createCorporateAction({
    modeOf: () => mode,
    paper,
    pipelineCrew: (id) => crews[id] || null,
    audit: (file, entry) => audits.push([file, entry]),
    auditFile: 'C:/audit.jsonl',
    NL: '\n',
  })
  return { execute, audits, applied, paper }
}

s.test('the action kind is validated first', async () => {
  const h = harness()
  await assert.rejects(() => h.execute({ action: 'merger', symbol: '700.HK' }), /action 只能是 split 或 dividend/)
  assert.equal(h.applied.length, 0)
})

s.test('a symbol is required', async () => {
  const h = harness()
  await assert.rejects(() => h.execute({ action: 'split', symbol: '  ' }), /symbol 必填/)
})

s.test('broker-backed modes refuse to edit the shadow book', async () => {
  const live = harness({ mode: 'live' })
  await assert.rejects(() => live.execute({ action: 'split', symbol: '700.HK', ratio: 2 }), /MODE_LIVE/)
  const bp = harness({ mode: 'broker-paper' })
  await assert.rejects(() => bp.execute({ action: 'split', symbol: '700.HK', ratio: 2 }), /MODE_LIVE/)
  assert.equal(live.applied.length + bp.applied.length, 0)
})

s.test('a crew-held position requires that crew token', async () => {
  const h = harness({
    holders: { positions: { '700.HK': { pipeline: 'PL000001' } } },
    crews: { PL000001: { id: 'CR000001', enabled: true, token: 'SECRET' } },
  })
  await assert.rejects(() => h.execute({ action: 'split', symbol: '700.HK', ratio: 2 }), /CREW_SCOPE.*PL000001/)
  await assert.rejects(
    () => h.execute({ action: 'split', symbol: '700.HK', ratio: 2, crew: 'WRONG' }),
    /CREW_SCOPE/,
  )
  assert.equal(h.applied.length, 0)
})

s.test('the owning crew may apply a split and the result is audited', async () => {
  const h = harness({
    holders: { positions: { '700.HK': { pipeline: 'PL000001' } } },
    crews: { PL000001: { id: 'CR000001', enabled: true, token: 'secret' } },
  })
  const text = await h.execute({ action: 'split', symbol: '700.hk', ratio: 2, crew: 'SECRET' })
  assert.match(text, /700\.HK 已按 2 拆股/)
  assert.deepEqual(h.applied, [['split', '700.HK', { ratio: 2 }]])
  assert.equal(h.audits.length, 1)
  assert.equal(h.audits[0][1].event, 'paper.corporate_action')
  assert.equal(h.audits[0][1].action, 'split')
})

s.test('a disabled crew no longer gates the action', async () => {
  const h = harness({
    holders: { shorts: { '700.HK': { pipeline: 'PL000002' } } },
    crews: { PL000002: { id: 'CR000002', enabled: false, token: 'X' } },
    dividend: { ok: true },
  })
  const text = await h.execute({ action: 'dividend', symbol: '700.HK', perShare: 1.2 })
  assert.match(text, /已派息 1\.2/)
  assert.deepEqual(h.applied, [['dividend', '700.HK', { perShare: 1.2 }]])
})

s.test('a book-side failure keeps its code prefix', async () => {
  const h = harness({ split: { ok: false, code: 'SPLIT_INVALID', message: 'ratio 必须大于 0' } })
  await assert.rejects(() => h.execute({ action: 'split', symbol: '700.HK', ratio: 0 }), /\[SPLIT_INVALID\] ratio 必须大于 0/)
  assert.equal(h.audits.length, 0)
})

await s.run()
