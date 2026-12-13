#!/usr/bin/env node
// Dump the registered tool surface (name, description, parameters) as JSON.
//
// Used by test/unit/tool-schema.mjs and scripts/check-schema.mjs: the
// host-facing schema is a contract, and a silent change to it (a renamed
// parameter, a dropped required flag) is the kind of break a units test on
// internals will not notice.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'

export async function collectTools() {
  // Boot only in a disposable home, never against the desktop's databases.
  const root = mkdtempSync(join(tmpdir(), 'lbt-dump-'))
  const keys = ['HOME', 'USERPROFILE', 'DSH_HOME', 'DSH_INSTALL_DIR']
  const saved = keys.map(key => [key, process.env[key]])
  try {
    process.env.HOME = process.env.USERPROFILE = process.env.DSH_HOME = root
    return await capture(root)
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(root, { recursive:true, force:true, maxRetries:3 })
  }
}

async function capture(root) {
  const stubDir = join(root, 'stub', 'dsh-tools', 'lib')
  mkdirSync(stubDir, { recursive: true })
  writeFileSync(join(stubDir, 'index.js'), 'export function defineTool(options) { return options }\nexport default { defineTool }\n')
  process.env.DSH_INSTALL_DIR = join(root, 'stub', 'install')

  const entry = new URL('../index.js', import.meta.url)
  const mod = await import(entry.href)

  const registered = []
  const disposers = []
  const ctx = {
    tools: { register: (definition) => { registered.push(definition); return () => {} } },
    effect: (fn) => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); return () => {} },
    get: () => null,
    on: () => {},
  }

  try {
    mod.apply(ctx, { mode:'paper', paperOnly:true, watchdogEnabled:false, useCli:false, publicQuotes:false })
  } finally {
    for (const dispose of disposers.reverse()) {
      await dispose()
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
