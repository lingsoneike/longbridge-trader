#!/usr/bin/env node
// The host-facing tool schema is a contract. `check:schema` fails when the
// registered surface and the committed snapshot diverge; `update:schema` is the
// explicit way to accept a change.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { collectTools } from './dump-tools.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const snapshotPath = join(here, '..', 'test', 'tool-schema.snapshot.json')
const expected = JSON.parse(readFileSync(snapshotPath, 'utf8'))
const actual = await collectTools()

const left = JSON.stringify(actual, null, 2)
const right = JSON.stringify(expected, null, 2)
if (left === right) {
  console.log(`tool schema ok (${actual.length} tools)`)
  process.exit(0)
}

const names = (list) => new Set(list.map((tool) => tool.name))
const added = [...names(actual)].filter((name) => !names(expected).has(name))
const missing = [...names(expected)].filter((name) => !names(actual).has(name))
console.error('tool schema changed:')
if (added.length) console.error(`  added:   ${added.join(', ')}`)
if (missing.length) console.error(`  removed: ${missing.join(', ')}`)
if (!added.length && !missing.length) console.error('  same tool names, different description/parameters')
console.error('run `npm run update:schema` and review the diff before committing.')
process.exit(1)
