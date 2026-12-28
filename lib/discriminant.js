import { chiSquareP } from './tables.js'
import { determinant, invert } from './linalg.js'
import { isCategorical, isUserMissing } from './missing.js'
import { round, zeroMatrix } from './util.js'

/**
 * Discriminant analysis (the linear kind SPSS calls "Discriminant").
 *
 * PSPP 2.1.3 answers `DISCRIMINANT` with "not yet implemented", so the whole
 * thing is fitted here: pooled within-class covariance, Fisher's linear
 * discriminant functions for classification, and the canonical discriminant
 * functions (eigenvalues of W⁻¹B) that SPSS prints as the eigenvalue table.
 */

function valueOf(variable, raw) {
  if (raw === null || raw === undefined || raw === '') return null
  if (isUserMissing(variable, raw)) return null
  if (variable?.type === 'string') return String(raw)
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

const labelOf = (variable, value) => {
  const labels = variable?.valueLabels ?? {}
  const labelled = labels[value]
  return labelled === undefined || labelled === '' ? String(value) : String(labelled)
}

function cholesky(matrix) {
  const size = matrix.length
  const lower = zeroMatrix(size)
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column <= row; column += 1) {
      let sum = matrix[row][column]
      for (let index = 0; index < column; index += 1) sum -= lower[row][index] * lower[column][index]
      if (row === column) {
        if (!(sum > 0) || !Number.isFinite(sum)) throw new Error('组内协方差矩阵不是正定的')
        lower[row][column] = Math.sqrt(sum)
      } else {
        lower[row][column] = sum / lower[column][column]
      }
    }
  }
  return lower
}

function symmetricEigenvalues(matrix) {
  const size = matrix.length
  const values = matrix.map((row) => row.map(Number))
  const scale = Math.max(1, ...values.flat().map(Math.abs))
  for (let sweep = 0; sweep < 100; sweep += 1) {
    let offDiagonal = 0
    for (let row = 0; row < size; row += 1) {
      for (let column = row + 1; column < size; column += 1) offDiagonal += values[row][column] * values[row][column]
    }
    if (offDiagonal <= 1e-28 * scale * scale) break
    for (let left = 0; left < size; left += 1) {
      for (let right = left + 1; right < size; right += 1) {
        const entry = values[left][right]
        if (Math.abs(entry) <= 1e-30 * scale) continue
        const theta = (values[right][right] - values[left][left]) / (2 * entry)
        const tangent = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
        const cosine = 1 / Math.sqrt(tangent * tangent + 1)
        const sine = tangent * cosine
        for (let index = 0; index < size; index += 1) {
          if (index === left || index === right) continue
          const leftValue = values[index][left]
          const rightValue = values[index][right]
          values[index][left] = cosine * leftValue - sine * rightValue
          values[left][index] = values[index][left]
          values[index][right] = sine * leftValue + cosine * rightValue
          values[right][index] = values[index][right]
        }
        const diagonalLeft = values[left][left]
        const diagonalRight = values[right][right]
        values[left][left] = cosine * cosine * diagonalLeft - 2 * sine * cosine * entry + sine * sine * diagonalRight
        values[right][right] = sine * sine * diagonalLeft + 2 * sine * cosine * entry + cosine * cosine * diagonalRight
        values[left][right] = 0
        values[right][left] = 0
      }
    }
  }
  return values.map((row, index) => row[index]).sort((left, right) => right - left)
}

function canonicalEigenvalues(within, between, count) {
  const size = within.length
  const lower = cholesky(within)
  const inverseLower = zeroMatrix(size)
  for (let column = 0; column < size; column += 1) {
    for (let row = column; row < size; row += 1) {
      let sum = row === column ? 1 : 0
      for (let index = column; index < row; index += 1) sum -= lower[row][index] * inverseLower[index][column]
      inverseLower[row][column] = sum / lower[row][row]
    }
  }
  const product = zeroMatrix(size)
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      let sum = 0
      for (let index = 0; index < size; index += 1) sum += inverseLower[row][index] * between[index][column]
      product[row][column] = sum
    }
  }
  const symmetric = zeroMatrix(size)
  for (let row = 0; row < size; row += 1) {
    for (let column = row; column < size; column += 1) {
      let sum = 0
      for (let index = 0; index < size; index += 1) sum += product[row][index] * inverseLower[column][index]
      symmetric[row][column] = sum
      symmetric[column][row] = sum
    }
  }
  return symmetricEigenvalues(symmetric).slice(0, count).map((value) => Math.max(0, value))
}

export function computeDiscriminant(dataset, options = {}) {
  const variables = dataset.variables ?? []
  const rows = dataset.rows ?? []
  const groupVariable = variables.find((variable) => variable.name === options.group)
  if (!groupVariable) throw new Error(`没有这个变量：${options.group}`)
  const names = Array.isArray(options.variables) ? options.variables.map(String) : []
  if (names.length === 0) throw new Error('判别分析至少需要一个判别变量')
  const predictors = names.map((name) => {
    const variable = variables.find((entry) => entry.name === name)
    if (!variable) throw new Error(`没有这个变量：${name}`)
    if (isCategorical(variable)) throw new Error(`判别变量要求数值变量：${name} 是文本变量`)
    return variable
  })
  const groupIndex = variables.findIndex((variable) => variable.name === options.group)
  const predictorIndex = predictors.map((variable) => variables.findIndex((entry) => entry.name === variable.name))

  const cases = []
  for (const row of rows) {
    const group = valueOf(groupVariable, row[groupIndex])
    if (group === null) continue
    const values = []
    let complete = true
    for (const index of predictorIndex) {
      const value = valueOf(variables[index], row[index])
      if (value === null) {
        complete = false
        break
      }
      values.push(value)
    }
    if (!complete) continue
    cases.push({ group: String(group), values })
  }
  if (cases.length === 0) throw new Error('没有可用个案：分组变量与判别变量都得有值')

  const order = []
  const groups = new Map()
  for (const entry of cases) {
    if (!groups.has(entry.group)) {
      groups.set(entry.group, [])
      order.push(entry.group)
    }
    groups.get(entry.group).push(entry.values)
  }
  if (order.length < 2) throw new Error('分组变量至少要两个组')
  if (order.length > 20) throw new Error('分组超过 20 个：判别分析的函数个数会失控，先合并稀有组')
  const width = predictors.length
  const total = cases.length
  if (total - order.length < width) {
    throw new Error(`个案太少：${total} 例、${order.length} 组、${width} 个判别变量，组内协方差矩阵没有自由度`)
  }

  // Group means and the pooled within-class covariance.
  const means = new Map()
  for (const key of order) {
    const members = groups.get(key)
    means.set(key, Array.from({ length: width }, (_, column) => members.reduce((sum, row) => sum + row[column], 0) / members.length))
  }
  const within = zeroMatrix(width)
  for (const key of order) {
    const members = groups.get(key)
    const center = means.get(key)
    for (const row of members) {
      for (let rowIndex = 0; rowIndex < width; rowIndex += 1) {
        for (let column = 0; column < width; column += 1) {
          within[rowIndex][column] += (row[rowIndex] - center[rowIndex]) * (row[column] - center[column])
        }
      }
    }
  }
  const degreesWithin = total - order.length
  const pooled = within.map((row) => row.map((entry) => entry / degreesWithin))
  let pooledInverse
  try {
    pooledInverse = invert(pooled)
  } catch (error) {
    throw new Error(`判别变量的组内协方差矩阵是奇异的（${error.message}）：通常是两个判别变量完全相关，去掉其中一个再试`)
  }

  // Between-class scatter, needed for the canonical functions and Wilks' lambda.
  const grand = Array.from({ length: width }, (_, column) => cases.reduce((sum, row) => sum + row.values[column], 0) / total)
  const totalScatter = zeroMatrix(width)
  for (const row of cases) {
    for (let rowIndex = 0; rowIndex < width; rowIndex += 1) {
      for (let column = 0; column < width; column += 1) {
        totalScatter[rowIndex][column] += (row.values[rowIndex] - grand[rowIndex]) * (row.values[column] - grand[column])
      }
    }
  }
  const between = zeroMatrix(width)
  for (const key of order) {
    const members = groups.get(key)
    const center = means.get(key)
    for (let rowIndex = 0; rowIndex < width; rowIndex += 1) {
      for (let column = 0; column < width; column += 1) {
        between[rowIndex][column] += members.length * (center[rowIndex] - grand[rowIndex]) * (center[column] - grand[column])
      }
    }
  }

  const determinantTotal = determinant(totalScatter)
  const determinantWithin = determinant(within)
  const wilks = determinantTotal === 0 ? 0 : determinantWithin / determinantTotal
  const functions = Math.min(order.length - 1, width)
  const eigenvalues = canonicalEigenvalues(within, between, functions)
  const eigenvalueTotal = eigenvalues.reduce((sum, value) => sum + value, 0)

  // Fisher's linear discriminant functions: a_g = S⁻¹·mean_g, constant read at
  // the pooled mean, so a case is classified by the largest score.
  const priors = options.priors === 'size'
    ? new Map(order.map((key) => [key, (groups.get(key) ?? []).length / total]))
    : new Map(order.map((key) => [key, 1 / order.length]))
  const fisher = new Map()
  for (const key of order) {
    const center = means.get(key)
    const weights = Array.from({ length: width }, (_, row) => pooledInverse[row].reduce((sum, entry, column) => sum + entry * center[column], 0))
    const constant = -0.5 * weights.reduce((sum, weight, column) => sum + weight * center[column], 0) + Math.log(priors.get(key))
    fisher.set(key, { weights, constant })
  }

  const scoreOf = (values, key) => {
    const { weights, constant } = fisher.get(key)
    return values.reduce((sum, value, column) => sum + value * weights[column], 0) + constant
  }

  const confusion = new Map(order.map((key) => [key, new Map(order.map((other) => [other, 0]))]))
  const hits = new Map(order.map((key) => [key, 0]))
  for (const entry of cases) {
    let best = order[0]
    let bestScore = scoreOf(entry.values, best)
    for (const key of order.slice(1)) {
      const score = scoreOf(entry.values, key)
      if (score > bestScore) {
        best = key
        bestScore = score
      }
    }
    confusion.get(entry.group).set(best, (confusion.get(entry.group).get(best) ?? 0) + 1)
    if (best === entry.group) hits.set(entry.group, (hits.get(entry.group) ?? 0) + 1)
  }

  const format = (value) => (Number.isFinite(value) ? round(value).toFixed(4) : '—')
  const formatP = (value) => {
    if (!Number.isFinite(value)) return '—'
    const rounded = round(value)
    return rounded < 0.001 ? '<0.001' : rounded.toFixed(3)
  }

  const classification = [
    ['实际组', ...order.map((key) => `预测：${labelOf(groupVariable, key)}`), '正确数', '正确率'],
    ...order.map((key) => {
      const row = [labelOf(groupVariable, key), ...order.map((other) => String(confusion.get(key).get(other) ?? 0))]
      const members = (groups.get(key) ?? []).length
      const correct = hits.get(key) ?? 0
      row.push(String(correct), `${((correct / members) * 100).toFixed(1)}%`)
      return row
    }),
  ]

  const eigenvaluesTable = eigenvalues.map((value, index) => [
    String(index + 1),
    format(value),
    `${((value / (eigenvalueTotal || 1)) * 100).toFixed(1)}%`,
    `${((eigenvalues.slice(0, index + 1).reduce((sum, entry) => sum + entry, 0) / (eigenvalueTotal || 1)) * 100).toFixed(1)}%`,
    format(Math.sqrt(value / (1 + value))),
  ])

  const fisherTable = predictors.map((variable, column) => [
    variable.name,
    ...order.map((key) => format(fisher.get(key).weights[column])),
  ])
  fisherTable.push(['常数项', ...order.map((key) => format(fisher.get(key).constant))])

  const lambdaChi = -(total - 1 - (width + order.length) / 2) * Math.log(Math.max(wilks, 1e-300))
  const lambdaDf = width * (order.length - 1)
  const correct = order.reduce((sum, key) => sum + (hits.get(key) ?? 0), 0)

  return {
    title: `${options.group} 的判别分析`,
    tables: [
      {
        caption: '分类结果',
        matrix: classification,
        notes: [
          `个案 ${total} 例，按 ${order.length} 组分类；先验概率${options.priors === 'size' ? '按各组个案数' : '相等'}。`,
          `总体正确率 ${((correct / total) * 100).toFixed(1)}%（${correct} / ${total}）。`,
        ],
      },
      {
        caption: '特征值',
        matrix: [['函数', '特征值', '方差百分比', '累积百分比', '典型相关'], ...eigenvaluesTable],
        notes: eigenvalues.length === 0 ? ['没有可估计的判别函数。'] : [],
      },
      {
        caption: 'Wilks 的 Lambda',
        matrix: [
          ['函数检验', 'Wilks 的 Lambda', '卡方', 'df', 'P'],
          ['1 到 ' + functions, format(wilks), format(lambdaChi), String(lambdaDf), formatP(chiSquareP(lambdaChi, lambdaDf))],
        ],
        notes: [
          'Wilks 的 Lambda 用组内与总散度矩阵的行列式之比；卡方近似取 Bartlett 的形式，小样本时只作参考。',
        ],
      },
      {
        caption: 'Fisher 线性判别函数',
        matrix: [['变量', ...order.map((key) => `组 ${labelOf(groupVariable, key)}`)], ...fisherTable],
        notes: ['系数已含先验常数项在内的是每组各自的判别式；把个案值代入后取分数最大的组。'],
      },
    ],
    model: {
      n: total,
      groups: order,
      wilks: round(wilks),
      lambdaChiSquare: round(lambdaChi),
      lambdaDf,
      lambdaP: formatP(chiSquareP(lambdaChi, lambdaDf)),
      eigenvalues: eigenvalues.map((value) => round(value)),
      weights: Object.fromEntries(order.map((key) => [key, fisher.get(key).weights.map((value) => round(value, 6))])),
      constants: Object.fromEntries(order.map((key) => [key, round(fisher.get(key).constant, 6)])),
      correct,
      accuracy: round(correct / total),
    },
  }
}
