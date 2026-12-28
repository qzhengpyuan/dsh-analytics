// Discriminant analysis: PSPP 2.1.3 has no DISCRIMINANT, so the pooled
// covariance, Fisher's functions and the canonical eigenvalues are all fitted in
// lib/discriminant.js. The Wilks'-lambda identity (Λ = Π 1/(1+λᵢ)) is the
// independent check: it ties the eigenvalue search to the determinant ratio.
import assert from 'node:assert/strict'

import { computeDiscriminant } from '../lib/discriminant.js'

let checks = 0
const check = (name, fn) => {
  try {
    fn()
    checks += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    console.error(`FAIL  ${name}: ${error.message}`)
    process.exitCode = 1
  }
}

const numeric = (extra = {}) => [
  { name: 'g', type: 'numeric', ...extra },
  { name: 'x', type: 'numeric' },
  { name: 'y', type: 'numeric' },
]

const clean = [
  [1, 2, 3], [1, 3, 5], [1, 4, 2], [1, 5, 6], [1, 3, 4], [1, 4, 5],
  [2, 9, 8], [2, 10, 11], [2, 11, 7], [2, 12, 10], [2, 10, 9], [2, 11, 12],
]

const overlapping = [
  [1, 1, 2], [1, 2, 1], [1, 3, 4], [1, 4, 3], [1, 2, 5],
  [2, 2, 3], [2, 3, 2], [2, 4, 5], [2, 5, 4], [2, 3, 3],
]

const threeGroups = [
  [1, 2, 3], [1, 3, 5], [1, 4, 2], [1, 5, 6], [1, 3, 4],
  [2, 9, 8], [2, 10, 11], [2, 11, 7], [2, 12, 10], [2, 10, 9],
  [3, 5, 10], [3, 6, 12], [3, 7, 9], [3, 4, 11], [3, 8, 13],
]

check('well separated groups are classified perfectly', () => {
  const out = computeDiscriminant({ variables: numeric(), rows: clean }, { group: 'g', variables: ['x', 'y'] })
  assert.equal(out.model.accuracy, 1, `accuracy ${out.model.accuracy}`)
  assert.equal(out.model.correct, 12)
  assert.ok(out.model.wilks < 0.2, `Wilks ${out.model.wilks} should be small when the groups are far apart`)
  const classification = out.tables[0].matrix
  assert.equal(classification[0][0], '实际组')
  assert.deepEqual(classification[0].slice(1, 3), ['预测：1', '预测：2'])
  assert.deepEqual(classification[1], ['1', '6', '0', '6', '100.0%'])
})

check("Wilks' lambda equals the product of 1/(1+λ) over the canonical functions", () => {
  const out = computeDiscriminant({ variables: numeric(), rows: threeGroups }, { group: 'g', variables: ['x', 'y'] })
  assert.equal(out.model.eigenvalues.length, 2, 'three groups give two functions')
  const product = out.model.eigenvalues.reduce((total, value) => total / (1 + value), 1)
  assert.ok(Math.abs(product - out.model.wilks) < 2e-3, `product ${product} vs Wilks ${out.model.wilks}`)
  assert.ok(out.model.eigenvalues[0] >= out.model.eigenvalues[1], 'the eigenvalues come back in descending order')
})

check('the classification table adds up and reports per-group hit rates', () => {
  const out = computeDiscriminant({ variables: numeric(), rows: overlapping }, { group: 'g', variables: ['x', 'y'] })
  const table = out.tables[0].matrix
  assert.equal(table.length, 3, 'a header plus one row per group')
  const predicted = table.slice(1).reduce((sum, row) => sum + row.slice(1, 3).reduce((inner, cell) => inner + Number(cell), 0), 0)
  assert.equal(predicted, 10, 'every case lands in exactly one cell')
  const diagonal = Number(table[1][1]) + Number(table[2][2])
  assert.equal(diagonal, out.model.correct, 'the diagonal is the number of hits')
  assert.ok(out.model.accuracy < 1, 'overlapping groups do not classify perfectly')
  assert.equal(table[1][3], String(out.model.correct - Number(table[2][2])))
})

check('value labels name the predicted groups', () => {
  const variables = numeric({ valueLabels: { 1: '对照组', 2: '病例组' } })
  const out = computeDiscriminant({ variables, rows: clean }, { group: 'g', variables: ['x', 'y'] })
  assert.deepEqual(out.tables[0].matrix[0].slice(1, 3), ['预测：对照组', '预测：病例组'])
  assert.equal(out.tables[0].matrix[1][0], '对照组')
})

check('a size prior is reported and does not change the function coefficients', () => {
  const equal = computeDiscriminant({ variables: numeric(), rows: clean }, { group: 'g', variables: ['x', 'y'] })
  const sized = computeDiscriminant({ variables: numeric(), rows: clean }, { group: 'g', variables: ['x', 'y'], priors: 'size' })
  assert.match(equal.tables[0].notes[0], /相等/, 'equal priors are stated')
  assert.match(sized.tables[0].notes[0], /按各组个案数/, 'size priors are stated')
  assert.deepEqual(equal.tables[3].matrix, sized.tables[3].matrix, 'the Fisher coefficients do not depend on the priors')
})

check('a text predictor, one group, collinear predictors and too few cases are refused', () => {
  const text = {
    variables: [{ name: 'g', type: 'numeric' }, { name: 'x', type: 'string' }, { name: 'y', type: 'numeric' }],
    rows: [[1, 'a', 2], [2, 'b', 3], [1, 'c', 2], [2, 'd', 3]],
  }
  assert.throws(() => computeDiscriminant(text, { group: 'g', variables: ['x'] }), /判别变量要求数值变量/, 'a text predictor is named')
  const oneGroup = { variables: numeric(), rows: [[1, 2, 3], [1, 3, 4], [1, 4, 5], [1, 5, 6]] }
  assert.throws(() => computeDiscriminant(oneGroup, { group: 'g', variables: ['x'] }), /至少要两个组/, 'one group is refused')
  const collinear = {
    variables: [
      { name: 'g', type: 'numeric' }, { name: 'x', type: 'numeric' }, { name: 'h', type: 'numeric' },
    ],
    rows: [[1, 1, 2], [1, 2, 4], [1, 3, 6], [2, 9, 18], [2, 10, 20], [2, 11, 22]],
  }
  assert.throws(() => computeDiscriminant(collinear, { group: 'g', variables: ['x', 'h'] }), /奇异/, 'collinear predictors are refused')
  assert.throws(() => computeDiscriminant({ variables: numeric(), rows: clean }, { group: 'g', variables: [] }), /至少需要一个判别变量/, 'no predictors is refused')
  const sparse = { variables: numeric(), rows: [[1, 1, 1], [2, 2, 2]] }
  assert.throws(() => computeDiscriminant(sparse, { group: 'g', variables: ['x', 'y'] }), /个案太少/, 'two cases and two predictors are refused')
})

check('cases with a missing value are dropped whole', () => {
  const rows = [...clean, [1, null, 5], [2, 10, null]]
  const out = computeDiscriminant({ variables: numeric(), rows }, { group: 'g', variables: ['x', 'y'] })
  assert.equal(out.model.n, 12, 'the two incomplete cases are gone')
})

check('non-diagonal within and between matrices give the analytic eigenvalues', () => {
  const rows = [
    [1, 4.317, 4.065], [1, 3.254, 3.615], [1, 3.627, 4.216], [1, 3.945, 3.464],
    [2, -4.86, 0.121], [2, -5.923, -0.329], [2, -5.55, 0.272], [2, -5.232, -0.48],
    [3, 2.138, -3.511], [3, 1.074, -3.961], [3, 1.447, -3.36], [3, 1.765, -4.112],
  ]
  const groups = new Map()
  for (const [g, x, y] of rows) {
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g).push([x, y])
  }
  const grand = [0, 1].map((column) => rows.reduce((sum, row) => sum + row[column + 1], 0) / rows.length)
  const within = [[0, 0], [0, 0]]
  const between = [[0, 0], [0, 0]]
  for (const members of groups.values()) {
    const center = [0, 1].map((column) => members.reduce((sum, row) => sum + row[column], 0) / members.length)
    for (const row of members) {
      for (let i = 0; i < 2; i += 1) for (let j = 0; j < 2; j += 1) within[i][j] += (row[i] - center[i]) * (row[j] - center[j])
    }
    for (let i = 0; i < 2; i += 1) for (let j = 0; j < 2; j += 1) between[i][j] += members.length * (center[i] - grand[i]) * (center[j] - grand[j])
  }
  const det = within[0][0] * within[1][1] - within[0][1] * within[1][0]
  const inverse = [[within[1][1] / det, -within[0][1] / det], [-within[1][0] / det, within[0][0] / det]]
  const product = [[0, 0], [0, 0]]
  for (let i = 0; i < 2; i += 1) for (let j = 0; j < 2; j += 1) product[i][j] = inverse[i][0] * between[0][j] + inverse[i][1] * between[1][j]
  const trace = product[0][0] + product[1][1]
  const determinant = product[0][0] * product[1][1] - product[0][1] * product[1][0]
  const root = Math.sqrt(trace * trace - 4 * determinant)
  const expected = [(trace + root) / 2, (trace - root) / 2]
  const out = computeDiscriminant({ variables: numeric(), rows }, { group: 'g', variables: ['x', 'y'] })
  assert.ok(Math.abs(out.model.eigenvalues[0] - expected[0]) < 1e-3, `first eigenvalue ${out.model.eigenvalues[0]} vs ${expected[0]}`)
  assert.ok(Math.abs(out.model.eigenvalues[1] - expected[1]) < 1e-3, `second eigenvalue ${out.model.eigenvalues[1]} vs ${expected[1]}`)
})

check('the Fisher table includes the constant term and the model exposes it', () => {
  const out = computeDiscriminant({ variables: numeric(), rows: overlapping }, { group: 'g', variables: ['x', 'y'], priors: 'size' })
  const table = out.tables[3].matrix
  assert.equal(table.length, 4, 'header + two predictors + constant')
  assert.equal(table.at(-1)[0], '常数项')
  assert.deepEqual(Object.keys(out.model.constants).sort(), ['1', '2'])
  assert.equal(out.model.weights['1'].length, 2)
  const keys = table[0].slice(1).map((heading) => heading.replace(/^组 /, ''))
  const weights = Object.fromEntries(keys.map((key) => [key, []]))
  const constants = {}
  for (const row of table.slice(1)) {
    if (row[0] === '常数项') keys.forEach((key, index) => { constants[key] = Number(row[index + 1]) })
    else keys.forEach((key, index) => weights[key].push(Number(row[index + 1])))
  }
  for (const key of keys) {
    assert.ok(Math.abs(constants[key] - out.model.constants[key]) < 0.001, `constant of group ${key}`)
    out.model.weights[key].forEach((weight, index) => assert.ok(Math.abs(weight - weights[key][index]) < 0.001))
  }
  let correct = 0
  for (const row of overlapping) {
    let best = null
    let bestScore = -Infinity
    for (const key of keys) {
      const score = row[1] * weights[key][0] + row[2] * weights[key][1] + constants[key]
      if (score > bestScore) {
        bestScore = score
        best = key
      }
    }
    if (Number(best) === row[0]) correct += 1
  }
  assert.equal(correct, out.model.correct, 'recomputing from the displayed table reproduces the model classification')
})

check('size priors shift only the Fisher constants, not the coefficients', () => {
  const rows = [...clean, [1, 4, 4], [1, 3, 3], [1, 4, 6], [1, 2, 4]]
  const equal = computeDiscriminant({ variables: numeric(), rows }, { group: 'g', variables: ['x', 'y'] })
  const sized = computeDiscriminant({ variables: numeric(), rows }, { group: 'g', variables: ['x', 'y'], priors: 'size' })
  assert.deepEqual(equal.tables[3].matrix.slice(1, -1), sized.tables[3].matrix.slice(1, -1), 'the weight rows are identical')
  const shifts = sized.tables[3].matrix.at(-1).slice(1).map((value, index) => Number(value) - Number(equal.tables[3].matrix.at(-1)[index + 1]))
  assert.ok(Math.abs(shifts[0] - Math.log(2 * 10 / 16)) < 0.0002, `group 1 prior shift ${shifts[0]}`)
  assert.ok(Math.abs(shifts[1] - Math.log(2 * 6 / 16)) < 0.0002, `group 2 prior shift ${shifts[1]}`)
})

console.log(`${checks} checks passed`)
