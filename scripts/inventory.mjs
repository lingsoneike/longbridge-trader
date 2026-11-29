// Module inventory: what exists, who imports whom, and which files are cycles.
//
// The plugin has no bundler and no framework DI, so the import graph *is* the
// architecture. This script reads it from source and prints:
//   - per-file exports, imports, fan-in/fan-out
//   - dependency cycles
//   - how much of index.js is still un-split (functions + lines)
//
//   node scripts/inventory.mjs            # table
//   node scripts/inventory.mjs --report   # also write docs/modules.md
import { readdirSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const wantReport = process.argv.includes('--report')

const FILES = ['index.js', ...readdirSync(join(root, 'lib')).filter((name) => name.endsWith('.js')).map((name) => `lib/${name}`)]

const modules = new Map()

function parse(file) {
  const text = readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n')
  const lines = text.split('\n')
  const exports = []
  const imports = []
  for (const line of lines) {
    const exp = line.match(/^export (?:async )?function (\w+)/) || line.match(/^export (?:const|let) (\w+)/) || line.match(/^export class (\w+)/)
    if (exp) exports.push(exp[1])
    const imp = line.match(/^import\s+\{([^}]+)\}\s+from\s+'([^']+)'/) || line.match(/^import\s+(\w+)\s+from\s+'([^']+)'/)
    if (imp) {
      const names = imp[1].includes(',') || !/^[\w$]+$/.test(imp[1].trim()) ? imp[1].split(',').map((part) => part.trim().split(/\s+as\s+/)[0]).filter(Boolean) : [imp[1].trim()]
      imports.push({ from: imp[2], names })
    }
  }
  const functions = []
  for (const line of lines) {
    const fn = line.match(/^(?:export )?(?:async )?function (\w+)/)
    if (fn) functions.push(fn[1])
  }
  return { file, lines: lines.length, text, exports, imports, functions }
}

for (const file of FILES) modules.set(file, parse(file))

// Resolve relative imports to repo files so fan-in is comparable.
function resolveTarget(from, spec) {
  if (!spec.startsWith('.')) return null
  const base = join(dirname(from), spec)
  const candidates = [`${base}.js`, join(base, 'index.js'), base]
  for (const candidate of candidates) {
    const rel = relative(root, candidate).replace(/\\/g, '/')
    if (modules.has(rel)) return rel
  }
  return null
}

const edges = [] // {from, to, names}
const fanIn = new Map(FILES.map((file) => [file, 0]))
const fanOut = new Map(FILES.map((file) => [file, 0]))
const unresolved = []
for (const [file, meta] of modules) {
  for (const imp of meta.imports) {
    const target = resolveTarget(file, imp.from)
    if (!target) {
      if (imp.from.startsWith('.')) unresolved.push({ file, spec: imp.from })
      continue
    }
    edges.push({ from: file, to: target, names: imp.names })
    fanIn.set(target, (fanIn.get(target) || 0) + 1)
    fanOut.set(file, (fanOut.get(file) || 0) + 1)
  }
}

// Cycles via DFS on the resolved graph.
const adj = new Map(FILES.map((file) => [file, edges.filter((edge) => edge.from === file).map((edge) => edge.to)]))
const state = new Map()
const cycles = []
function visit(node, stack) {
  if (state.get(node) === 'done') return
  if (state.get(node) === 'open') {
    const start = stack.indexOf(node)
    cycles.push([...stack.slice(start), node])
    return
  }
  state.set(node, 'open')
  stack.push(node)
  for (const next of adj.get(node) || []) visit(next, stack)
  stack.pop()
  state.set(node, 'done')
}
for (const file of FILES) visit(file, [])

// What is left inside index.js, grouped by prefix, to show the un-split surface.
const indexMeta = modules.get('index.js')
const registered = (indexMeta.text.match(/tool\(\{/g) || []).length
const toolNames = [...indexMeta.text.matchAll(/name: '(lb_[a-z_]+)'/g)].map((match) => match[1])

const rows = [...modules.values()]
  .map((meta) => ({
    file: meta.file,
    lines: meta.lines,
    exports: meta.exports.length,
    fanIn: fanIn.get(meta.file) || 0,
    fanOut: fanOut.get(meta.file) || 0,
    deps: edges.filter((edge) => edge.from === meta.file).map((edge) => edge.to.replace(/^lib\//, '')).join(', '),
  }))
  .sort((a, b) => b.lines - a.lines)

const totalLines = rows.reduce((sum, row) => sum + row.lines, 0)
const libLines = rows.filter((row) => row.file.startsWith('lib/')).reduce((sum, row) => sum + row.lines, 0)

console.log(`\n  ${rows.length} modules, ${totalLines} lines (lib/ ${libLines}, index.js ${indexMeta.lines})\n`)
for (const row of rows.slice(0, 20)) {
  console.log(
    `  ${row.file.padEnd(22)} ${String(row.lines).padStart(5)}L  exports ${String(row.exports).padStart(2)}  in ${String(row.fanIn).padStart(2)} out ${String(row.fanOut).padStart(2)}`,
  )
}
console.log(`\n  cycles: ${cycles.length ? cycles.map((cycle) => cycle.join(' -> ')).join('; ') : 'none'}`)
console.log(`  unresolved relative imports: ${unresolved.length ? unresolved.map((item) => `${item.file} -> ${item.spec}`).join('; ') : 'none'}`)
console.log(`  index.js: ${registered} tool definitions (${toolNames.length} names), ${indexMeta.functions.length} functions`)

if (wantReport) {
  const out = join(root, 'docs')
  mkdirSync(out, { recursive: true })
  const md = [
    '# Module inventory',
    '',
    `Generated by \`node scripts/inventory.mjs --report\`. ${rows.length} modules, ${totalLines} lines (lib/ ${libLines}, index.js ${indexMeta.lines}).`,
    '',
    '## Layers',
    '',
    '- `lib/` — domain and infrastructure modules, imported by `index.js` and by tests.',
    '- `index.js` — composition root: settings, persistence, tool registration, HTTP routes, UI snapshot.',
    '- `ui/**` — panel, built into `client.js` by `scripts/build-ui.mjs`.',
    '',
    '## Modules',
    '',
    '| File | Lines | Exports | Fan-in | Fan-out | Imports |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
    ...rows.map((row) => `| \`${row.file}\` | ${row.lines} | ${row.exports} | ${row.fanIn} | ${row.fanOut} | ${row.deps || '—'} |`),
    '',
    '## Problems found',
    '',
    cycles.length ? `- Dependency cycles: ${cycles.map((cycle) => `\`${cycle.join(' -> ')}\``).join(', ')}` : '- No dependency cycles between modules.',
    unresolved.length ? `- Unresolved relative imports: ${unresolved.map((item) => `\`${item.file} -> ${item.spec}\``).join(', ')}` : '- Every relative import resolves to a real file.',
    `- \`index.js\` still holds ${indexMeta.lines} lines and ${indexMeta.functions.length} functions: settings, HTTP routes, ${registered} tool definitions and the whole UI snapshot.`,
    '',
    '## Tool names in index.js',
    '',
    `- ${toolNames.join(', ')}`,
    '',
  ]
  writeFileSync(join(out, 'modules.md'), `${md.join('\n')}\n`)
  console.log('\n  wrote docs/modules.md')
}
