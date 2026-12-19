// Variable reordering: the host reorders variables and every row's cells
// together, so a column can never end up attached to the wrong variable.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Workspace } from '../lib/workspace.js'

let passed = 0
let failed = 0
// Callers do not await, so the runs are collected and the summary waits.
const pending = []
const check = (name, fn) => {
  const run = (async () => {
    try {
      await fn()
      passed += 1
      console.log(`ok  ${name}`)
    } catch (error) {
      failed += 1
      console.log(`FAIL  ${name}\n    ${error.message}`)
    }
  })()
  pending.push(run)
  return run
}

const make = () => {
  const workspace = new Workspace({ id: 'order', root: mkdtempSync(join(tmpdir(), 'order-')) })
  workspace.dataset = {
    variables: ['ID', 'Before', 'After', 'Diff'].map((name, index) => ({ name, position: index + 1 })),
    rows: [[1, 10, 12, 2], [2, 20, 18, -2], [3, 30, 33, 3]],
  }
  return workspace
}

check('moving a variable to the front carries its column', () => {
  const workspace = make()
  const result = workspace.moveVariable('Diff', 1)
  assert.deepEqual(result.order, ['Diff', 'ID', 'Before', 'After'])
  assert.deepEqual(workspace.dataset.rows[0], [2, 1, 10, 12])
  assert.deepEqual(workspace.dataset.rows[2], [3, 3, 30, 33])
})

check('moving to the end keeps every row aligned', () => {
  const workspace = make()
  workspace.moveVariable('ID', 4)
  assert.deepEqual(workspace.dataset.variables.map((entry) => entry.name), ['Before', 'After', 'Diff', 'ID'])
  assert.deepEqual(workspace.dataset.rows[1], [20, 18, -2, 2])
})

check('positions are rewritten to 1..n after the move', () => {
  const workspace = make()
  workspace.moveVariable('After', 2)
  assert.deepEqual(workspace.dataset.variables.map((entry) => entry.position), [1, 2, 3, 4])
})

check('a move is one undo entry and undo puts the order back', () => {
  const workspace = make()
  workspace.moveVariable('Diff', 1)
  assert.equal(workspace.undoStack.at(-1).label, '调整变量顺序')
  workspace.undo()
  assert.deepEqual(workspace.dataset.variables.map((entry) => entry.name), ['ID', 'Before', 'After', 'Diff'])
  assert.deepEqual(workspace.dataset.rows[0], [1, 10, 12, 2])
})

check('an out-of-range position is clamped instead of throwing', () => {
  const workspace = make()
  workspace.moveVariable('After', 99)
  assert.deepEqual(workspace.dataset.variables.map((entry) => entry.name), ['ID', 'Before', 'Diff', 'After'])
})

check('an unknown variable is refused', () => {
  const workspace = make()
  assert.throws(() => workspace.moveVariable('Nope', 1), /没有这个变量：Nope/)
})

check('a paste past the last case grows the table', () => {
  const workspace = make()
  const cells = []
  for (let row = 0; row < 5; row += 1) {
    for (const [column, name] of ['ID', 'Before', 'After', 'Diff'].entries()) {
      cells.push({ row, variable: name, value: row * 10 + column })
    }
  }
  const result = workspace.setCells(cells, { extend: true })
  assert.equal(workspace.dataset.rows.length, 5, 'two new cases')
  assert.equal(result.addedCases, 2)
  assert.equal(workspace.dataset.variables.length, 4)
  assert.deepEqual(workspace.dataset.rows[4], ['40', '41', '42', '43'], 'every pasted value landed in its own column')
})

check('an extending paste grows cases but never duplicates a variable', () => {
  const workspace = make()
  const cells = [{ row: 3, variable: 'ID', value: 4 }, { row: 4, variable: 'Diff', value: 7 }]
  const result = workspace.setCells(cells, { extend: true })
  assert.equal(workspace.dataset.rows.length, 5)
  assert.equal(result.addedCases, 2)
  assert.equal(result.addedVariables, 0)
  assert.equal(workspace.dataset.rows[4][3], '7', 'a string variable keeps the pasted text')
})

// A block copied from a spreadsheet past the last column carries V<n>
// placeholders; they must create real variables, not fail the paste.
check('an extending paste past the last variable creates the columns', () => {
  const workspace = make()
  const result = workspace.setCells([
    { row: 0, variable: 'V5', value: 5 },
    { row: 0, variable: 'V6', value: 6 },
  ], { extend: true })
  assert.equal(result.addedVariables, 2)
  assert.deepEqual(workspace.dataset.variables.map((entry) => entry.name).slice(-2), ['V5', 'V6'])
  assert.equal(workspace.dataset.rows[0][5], 6, 'the pasted value landed in the new column')
})

if (failed) process.exitCode = 1

// 30 snapshots of a big dataset is not a count problem, it is a memory problem:
// a step count alone let the stack reach gigabytes, and the process died with the
// user's session inside it. The stack also has a cell budget now, and it says
// when a step was dropped rather than pretending the history is complete.
check('the undo stack keeps to a total cell budget, not just a step count', () => {
  const workspace = make()
  workspace.historyLimit = 30
  workspace.historyBudgetCells = 9
  workspace.pushHistory('第一次')
  workspace.pushHistory('第二次')
  workspace.pushHistory('第三次')
  workspace.pushHistory('第四次')
  // 4 rows x 4 columns = 16 cells per snapshot, so the budget of 9 keeps 1.
  assert.equal(workspace.undoStack.length, 1, 'kept ' + workspace.undoStack.length + ' steps')
  assert.equal(workspace.undoStack[0].label, '第四次', 'the newest step is the one kept')
  assert.equal(workspace.historyInfo().dropped, 3, 'the panel can say how many steps went')
  // A single cell edit counts as one cell, not as a whole snapshot: it can stay
  // while a snapshot that would blow the budget is dropped.
  workspace.pushCellHistory(0, 1, 10, 11)
  assert.equal(workspace.undoStack.length, 1)
  assert.equal(workspace.undoStack[0].label, '编辑单元格', 'the cheap step survives, the expensive one goes')
})

check('renaming a variable keeps its column and can be undone', () => {
  const workspace = make()
  assert.equal(workspace.updateVariable('Before', { name: 'pre' }).name, 'pre')
  assert.deepEqual(workspace.dataset.variables.map((variable) => variable.name), ['ID', 'pre', 'After', 'Diff'])
  assert.deepEqual(workspace.dataset.rows[0], [1, 10, 12, 2])
  workspace.undo()
  assert.deepEqual(workspace.dataset.variables.map((variable) => variable.name), ['ID', 'Before', 'After', 'Diff'])
})

check('a rename is refused when the name is taken or illegal', () => {
  const workspace = make()
  assert.throws(() => workspace.updateVariable('ID', { name: 'after' }), /已经有同名变量/)
  assert.throws(() => workspace.updateVariable('ID', { name: '2nd' }), /变量名不合法/)
  assert.throws(() => workspace.updateVariable('ID', { name: '  ' }), /变量名不能为空/)
  assert.deepEqual(workspace.dataset.variables.map((variable) => variable.name), ['ID', 'Before', 'After', 'Diff'])
})

check('edits are refused while the engine owns the data', () => {
  // A persist run ends by replacing every row from work.sav; an edit that
  // landed mid-run used to return 200 and then disappear.
  const workspace = make()
  workspace.busyDepth = 1
  assert.throws(() => workspace.setCell(0, 'ID', 9), /正在运行分析/)
  assert.throws(() => workspace.setCells([{ row: 0, variable: 'ID', value: 9 }]), /正在运行分析/)
  assert.throws(() => workspace.undo(), /正在运行分析/)
  assert.throws(() => workspace.sortCases([{ variable: 'ID', order: 'A' }]), /正在运行分析/)
  workspace.busyDepth = 0
  const written = workspace.setCell(0, 'ID', 9)
  assert.equal(String(written.value), '9')
  assert.equal(written.variable, 'ID')
  assert.equal(String(workspace.dataset.rows[0][0]), '9')
})

check('a truncated dataset refuses to write itself back', () => {
  // Only the first maxRows cases are in memory; flushing work.sav from them
  // would replace the file with that prefix. writeSav never runs here, so the
  // check is the rejection itself.
  const workspace = make()
  workspace.dataset.truncated = true
  workspace.dataset.dirty = true
  return assert.rejects(workspace.workSav(), /会把后面的个案丢掉/)
})

check('a running analysis blocks release and clearOutput', async () => {
  // Releasing mid-run used to start a second pspp that overwrote work.sav with
  // a shorter file (120001 cases became 30768), and clearing the output tree
  // pulled runs/3 out from under the running process.
  const workspace = make()
  workspace.busyDepth = 1
  assert.equal(await workspace.release(), false, 'release refuses while busy')
  assert.equal(workspace.dataset.evicted, undefined, 'the dataset stays in memory')
  await assert.rejects(workspace.clearOutput(), /正在运行分析/)
  workspace.busyDepth = 0
  assert.equal(await workspace.release(), true, 'release works when idle')
  assert.equal(workspace.dataset.evicted, true)
  assert.equal(workspace.dataset.rows.length, 0)
})

check('force reaches the working-file flush', async () => {
  // save(force) told the caller to pass force and then the flush refused with
  // the same guard, so the way out did not exist.
  const workspace = make()
  workspace.dataset.truncated = true
  workspace.dataset.dirty = true
  await assert.rejects(workspace.workSav(), /会把后面的个案丢掉/)
  // With force the truncation guard steps aside; what fails next is the engine
  // call, which is exactly what the escape hatch promises to reach.
  await assert.rejects(workspace.workSav({ force: true }), (error) => !/会把后面的个案丢掉/.test(error.message))
})

check('table edits persist with the output snapshot and come back on restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'persist-'))
  const workspace = new Workspace({ id: 'persist', root, engine: { source: 'test', bin: null } })
  workspace.dataset = { variables: [{ name: 'x', position: 1 }], rows: [[1]] }
  workspace.appendItems([{ kind: 'table', id: 'table-1', runId: 7, title: 'T', table: { caption: 'C', matrix: [['a', 'b'], ['1', '2']] } }])
  const saved = await workspace.updateTableEdits('table-1', { headers: ['A', 'B'], widths: [120, 80], footnote: 'note', caption: 'Cap' })
  assert.deepEqual(saved.item.table.edits, { headers: ['A', 'B'], widths: [120, 80], footnote: 'note', caption: 'Cap' })
  const snapshot = JSON.parse(readFileSync(join(workspace.dir, 'outputs.json'), 'utf8'))
  assert.equal(snapshot.items[0].table.edits.caption, 'Cap', 'the edit is on disk, not only in memory')
  const restarted = new Workspace({ id: 'persist', root })
  await restarted.restoreOutputs()
  await restarted.restoreRunSequence()
  assert.equal(restarted.items.length, 1)
  assert.deepEqual(restarted.items[0].table.edits.headers, ['A', 'B'])
  assert.ok(restarted.seq >= 7, 'a new run must not reuse an id still present in the output')
  await workspace.updateTableEdits('table-1', null)
  assert.equal(workspace.items[0].table.edits, undefined, 'reset removes the edits')
})

await Promise.all(pending)
console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed ? 1 : 0
