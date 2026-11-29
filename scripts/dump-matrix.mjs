#!/usr/bin/env node
// T1.5: freeze the exposure matrix. Any preset or catalog change that moves a
// tool between presets fails test/unit/tool-matrix.mjs until this is re-run.
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { toolMatrix } from '../lib/tool-catalog.js'

const here = dirname(fileURLToPath(import.meta.url))
const target = join(here, '..', 'test', 'tool-matrix.snapshot.json')
const text = `${JSON.stringify(toolMatrix(), null, 2)}\n`
writeFileSync(target, text)
process.stdout.write(`wrote ${target}\n`)
