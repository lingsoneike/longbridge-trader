// Data contracts only. No rendering, browser, account, or chat services.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createAgentPanelHandoff } from '../../lib/agent-panel-handoff.js'
import { suite } from './_harness.mjs'

const s = suite('assistant-home')
const modules = new Map()
for (const file of ['core/locale', 'core/format', 'components/ActionList', 'pages/Home']) {
  const source = readFileSync(new URL(`../../ui/${file}.js`, import.meta.url), 'utf8')
  new Function('define', source)((id, deps, factory) => modules.set(id, factory(...deps.map(dep => modules.get(dep)))))
}
const home = modules.get('pages/Home')
const locale = modules.get('core/locale')
const dict = lang => JSON.parse(readFileSync(new URL(`../../locale/${lang}.json`, import.meta.url), 'utf8')).panel
const zh = dict('zh'), en = dict('en')

s.test('each allowed Host topic has a named destination in both languages', async () => {
  const link = createAgentPanelHandoff({ scope: () => ({ mode: 'paper', epoch: 0 }) })
  try {
    for (const topic of link.definition.parameters.properties.topic.enum) {
      await link.definition.execute({ topic })
      const data = { mode: 'paper', agentPanelRequest: link.snapshot() }
      assert.equal(home.requestFor(data).topic, topic)
      assert.ok(['trade', 'workspace', 'settings', 'crews', 'pipelines', 'knowledge'].includes(home.destination(topic)))
      assert.equal(home.label(topic), zh[`home.${topic}`])
      assert.ok(en[`home.${topic}`])
      assert.equal(home.requestFor({ ...data, mode: 'broker-paper' }), null)
    }
  } finally { link.dispose() }
})

s.test('expired hints, prototype names, action codes and dashboard shortcuts cannot navigate', () => {
  const hint = { mode: 'paper', topic: 'account', id: 'test', expiresAt: Date.now() + 5000 }
  for (const patch of [{ id: '' }, { expiresAt: Date.now() }, { expiresAt: Infinity }, { topic: 'more' }, { topic: '__proto__' }, { topic: 'order-cancel' }]) {
    assert.equal(home.requestFor({ mode: 'paper', agentPanelRequest: { ...hint, ...patch } }), null)
  }
})

s.test('overview never combines currencies or forwards raw position or confirmation fields', () => {
  const account = {
    cash: [{ currency: 'HKD', amount: 0 }, { currency: 'USD', cash: 25, secret: 'private' }, { currency: 'CNY', amount: NaN }],
    positions: ['HKD', 'USD'].map(currency => ({ currency, lastPrice: 10, unrealizedPnl: 7, symbol: 'private' })),
    totals: ['HKD', 'USD'].map(currency => ({ currency, unrealizedPnl: 7 })),
  }
  const data = { mode: 'paper', account, tickets: [{ confirmCode: 'private' }] }
  assert.deepEqual(home.accountSummary(data), { money: [{ currency: 'HKD', amount: 0 }, { currency: 'USD', amount: 25 }], gain: [{ currency: 'HKD', value: 7 }, { currency: 'USD', value: 7 }], missingPrice: false })
  assert.deepEqual(home.accountSummary({ ...data, exposure: { unpriced: ['private'] } }).gain, [])
  for (const patch of [{ note: 'private' }, { totals: account.totals.slice(1) }, { positions: [{ ...account.positions[0], lastPrice: 0 }] }]) {
    assert.deepEqual(home.accountSummary({ ...data, account: { ...account, ...patch } }).gain, [])
  }
})

s.test('load failure reasons use safe localized text, including plain HTTP denials and timeouts', () => {
  for (const [lang, strings] of [['en', en], ['zh', zh]]) {
    locale.adoptHostLocale({ get: key => key === 'locale' ? { getLocale: () => ({ active: lang }) } : null })
    for (const [fields, key] of [[{ status: 403, code: 'AUTH_UNAVAILABLE' }, 'authDown'], [{ status: 403, code: 'NON_JSON' }, 'denied'], [{ status: 401 }, 'denied'], [{ code: 'REQUEST_TIMEOUT' }, 'timeout'], [{ status: 500 }, 'error']]) {
      const text = home.loadError({ ...fields, message: 'private' })
      assert.equal(text, strings[`home.${key}`])
      assert.doesNotMatch(text, /private/)
    }
  }
})

s.test('draft remains fixed, read-only and non-overwriting; sidebar and home agree', () => {
  for (const [lang, strings] of [['zh', zh], ['en', en]]) {
    locale.adoptHostLocale({ get: key => key === 'locale' ? { getLocale: () => ({ active: lang }) } : null })
    assert.deepEqual(home.checkAccountDraft({ confirmCode: 'private' }), { prompt: strings['home.prompt'], whenDraftExists: 'keep' })
    assert.match(strings['home.prompt'], /lb_status/)
    assert.match(strings['home.prompt'], /只读|read-only/)
    assert.equal(strings['sidebar.label'], strings['home.title'])
    for (const key of Object.keys(zh).filter(key => key.startsWith('home.'))) {
      assert.ok(strings[key]); assert.equal(locale.t(`panel.${key}`, zh[key]), strings[key])
    }
  }
})

await s.run()
