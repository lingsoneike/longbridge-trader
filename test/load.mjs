// Loads the plugin entry the way the host does (defineTool from the install dir)
// and runs apply() against a minimal ctx, so a load-time/runtime error shows up
// here instead of as "the panel is gone".
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'

const root = join(tmpdir(), 'lbt-harness')
const stubDir = join(root, 'stub', 'dsh-tools', 'lib')
mkdirSync(stubDir, { recursive: true })
writeFileSync(join(stubDir, 'index.js'), 'export function defineTool(options) { return options }\nexport default { defineTool }\n')
process.env.DSH_INSTALL_DIR = join(root, 'stub', 'install')

const entry = new URL('../index.js', import.meta.url)
const mod = await import(pathToFileURL(entry.pathname.replace(/^\//, '')).href)

const registered = []
const ctx = {
  tools: { register: (definition) => { registered.push(definition.name); return () => {} } },
  effect: (fn) => { const dispose = fn(); return () => (typeof dispose === 'function' ? dispose() : undefined) },
  get: () => null,
  on: () => {},
}

try {
  mod.apply(ctx, { mode: 'paper' })
  console.log(`ok   apply() registered ${registered.length} tools`)
  const missing = registered.filter((name) => !name.startsWith('lb_'))
  if (missing.length) throw new Error(`unexpected tool names: ${missing.join(', ')}`)
  const expect = ['lb_status', 'lb_quote', 'lb_propose', 'lb_review', 'lb_execute_ticket', 'lb_pipeline', 'lb_crew', 'lb_allocate']
  for (const name of expect) {
    if (!registered.includes(name)) throw new Error(`missing tool ${name}`)
  }
  console.log(`ok   core tools present (${registered.join(', ')})`)
} catch (error) {
  console.error(`FAIL apply() threw: ${error && (error.stack || error.message)}`)
  process.exit(1)
}
