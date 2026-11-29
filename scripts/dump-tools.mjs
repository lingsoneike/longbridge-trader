#!/usr/bin/env node
// Dump the registered tool surface (name, description, parameters) as JSON.
//
// Used by test/unit/tool-schema.mjs and scripts/check-schema.mjs: the
// host-facing schema is a contract, and a silent change to it (a renamed
// parameter, a dropped required flag) is the kind of break a units test on
// internals will not notice.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'

export async function collectTools() {
  const root = join(tmpdir(), 'lbt-dump')
  const stubDir = join(root, 'stub', 'dsh-tools', 'lib')
  mkdirSync(stubDir, { recursive: true })
  writeFileSync(join(stubDir, 'index.js'), 'export function defineTool(options) { return options }\nexport default { defineTool }\n')
  process.env.DSH_INSTALL_DIR = join(root, 'stub', 'install')

  const entry = new URL('../index.js', import.meta.url)
  const mod = await import(pathToFileURL(entry.pathname.replace(/^\//, '')).href)

  const registered = []
  const disposers = []
  const ctx = {
    tools: { register: (definition) => { registered.push(definition); return () => {} } },
    effect: (fn) => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return () => {} },
    get: () => null,
    on: () => {},
  }

  mod.apply(ctx, { mode: 'paper' })
  for (const dispose of disposers.reverse()) {
    try {
      dispose()
    } catch {
      // dump-only run; a failing disposer does not matter
    }
  }

  return registered
    .map((definition) => ({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

const main = process.argv[1] ? pathToFileURL(process.argv[1]).href === import.meta.url : false
if (main) {
  const surface = await collectTools()
  process.stdout.write(`${JSON.stringify(surface, null, 2)}\n`)
  process.exit(0)
}
