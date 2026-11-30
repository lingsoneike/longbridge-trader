import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { suite } from './unit/_harness.mjs'

// T8.5 结构约束：lib/ 不得反向依赖组合根，工具模块不得自己注册工具，
// 组合根行数有预算（只降不升）。这些是「拆分没有把依赖方向搞反」的护栏，
// 不是行为测试。
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const INDEX_BUDGET = 4004_991

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (name.endsWith('.js') || name.endsWith('.mjs')) out.push(full)
  }
  return out
}

const libFiles = walk(join(root, 'lib'))

const s = suite('architecture')

s.test('lib/ never imports the composition root', () => {
  for (const file of libFiles) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const spec = match[1]
      assert.ok(
        !/^(\.\.\/)+index\.js$/.test(spec) && spec !== '../index.js' && spec !== '../../index.js',
        `${relative(root, file)} imports the composition root via ${spec}`,
      )
    }
  }
})

s.test('tool modules never register themselves with dsh-tools', () => {
  const toolFiles = walk(join(root, 'lib', 'tools'))
  for (const file of toolFiles) {
    const text = readFileSync(file, 'utf8')
    assert.ok(!text.includes("from 'dsh-tools'"), `${relative(root, file)} imports dsh-tools`)
    assert.ok(!text.includes('from "dsh-tools"'), `${relative(root, file)} imports dsh-tools`)
  }
})

s.test('every tool module is reachable from the registry table', () => {
  const index = readFileSync(join(root, 'index.js'), 'utf8')
  const names = readdirSync(join(root, 'lib', 'tools'))
    .filter((name) => name.endsWith('.js'))
    .map((name) => name.replace(/\.js$/, ''))
  for (const name of names) {
    assert.match(index, new RegExp(`lib/tools/${name}\\.js`), `${name}.js is not imported by index.js`)
  }
})

s.test('the composition root stays under its line budget', () => {
  const lines = readFileSync(join(root, 'index.js'), 'utf8').split('\n').length - 1
  assert.ok(lines <= INDEX_BUDGET, `index.js is ${lines} lines, budget ${INDEX_BUDGET}`)
})

await s.run()
