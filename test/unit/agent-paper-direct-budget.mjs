import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentPaperDirectBudget, prepareAgentPaperBudgetReservation } from '../../lib/team/agent-paper-direct-budget.js'
const dir = mkdtempSync(join(tmpdir(), 'agent-paper-budget-'))
const file = join(dir, 'budget.sqlite')
let db = new DatabaseSync(file)
try {
let budget = createAgentPaperDirectBudget({ reserve: prepareAgentPaperBudgetReservation(db) })
const row = { scope: 'account-pipeline', day: '2026-12-04', quantity: 200, price: 20.5,
  caps: { maxOrderNotional: 4500, maxDailyNotional: 9000, maxNotional: 8000, maxDailyOrders: 2 } }
assert.equal(budget.consume({ ...row, price: 23 }), false)
assert.equal(budget.consume(row), true)
assert.equal(budget.consume(row), false)
assert.equal(budget.consume({ ...row, scope: 'other-account-pipeline' }), true)
assert.equal(budget.consume({ ...row, caps: undefined }), false)
assert.equal(budget.consume({ ...row, day: '2026-12-05', caps: { ...row.caps, maxDailyOrders: 1 } }), true)
assert.equal(budget.consume({ ...row, day: '2026-12-05', caps: { ...row.caps, maxDailyOrders: 1 } }), false)
db.close()
db = new DatabaseSync(file)
budget = createAgentPaperDirectBudget({ reserve: prepareAgentPaperBudgetReservation(db) })
assert.equal(budget.consume(row), false)
assert.equal(createAgentPaperDirectBudget().consume(row), false)
assert.equal(createAgentPaperDirectBudget({ reserve() { throw Error('disk failure') } }).consume(row), false)
console.log('Direct paper budget checks passed')
} finally { db.close(); rmSync(dir, { recursive: true, force: true }) }
