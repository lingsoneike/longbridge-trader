#!/usr/bin/env node
// Regenerate the tool table in README.md from lib/tool-catalog.js.
//
// The table is generated, never hand-edited: `--check` fails when README and the
// catalog disagree, so adding a tool without updating the docs breaks CI.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TOOL_CATALOG, TOOL_GROUPS } from '../lib/tool-catalog.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const readme = path.join(here, '..', 'README.md')
const START = '<!-- tools:start -->'
const END = '<!-- tools:end -->'

export function renderToolTable() {
  const rows = ['| Tool | What it does | Group | Risk | Side effect |', '| --- | --- | --- | --- | --- |']
  const ordered = [...TOOL_CATALOG].sort((a, b) => {
    const group = TOOL_GROUPS.indexOf(a.group) - TOOL_GROUPS.indexOf(b.group)
    return group !== 0 ? group : a.name.localeCompare(b.name)
  })
  for (const entry of ordered) {
    const effect = entry.risk === 'orders' ? '**orders**' : entry.risk === 'local' ? 'local only' : 'none'
    rows.push(`| \`${entry.name}\` | ${entry.summary} | ${entry.group} | ${entry.risk} | ${effect} |`)
  }
  return rows.join('\n')
}

export function spliceReadme(source) {
  const start = source.indexOf(START)
  const end = source.indexOf(END)
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`README.md 缺少 ${START} / ${END} 标记，无法生成工具表。`)
  }
  // Preserve the file's line endings: an editor on Windows turns the table into
  // CRLF, and a generator that writes LF would make `--check` fail forever.
  const nl = source.includes('\r\n') ? '\r\n' : '\n'
  const table = renderToolTable().replace(/\n/g, nl)
  return `${source.slice(0, start + START.length)}${nl}${table}${nl}${source.slice(end)}`
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check')
  const current = readFileSync(readme, 'utf8')
  const next = spliceReadme(current)
  if (check) {
    if (current !== next) {
      console.error('README 工具表与 lib/tool-catalog.js 不一致：运行 node scripts/gen-tool-docs.mjs 重新生成。')
      process.exit(1)
    }
    console.log('ok   README tool table matches lib/tool-catalog.js')
  } else if (current === next) {
    console.log('ok   README tool table already up to date')
  } else {
    writeFileSync(readme, next, 'utf8')
    console.log(`ok   README tool table regenerated (${TOOL_CATALOG.length} tools)`)
  }
}
