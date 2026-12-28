import { isUserMissing } from './missing.js'
import { solve } from './linalg.js'
import { dot, mean, round4 } from './util.js'
import { normalCdf } from './dist.js'
/**
 * Collinearity diagnostics computed here rather than by the engine.
 *
 * PSPP 2.1.3's REGRESSION with /STATISTICS=TOL crashes about one run in six
 * inside gsl_blas_dsymm ("matrix/vector sizes are not conformant", exit 19)
 * and writes no output at all, while the identical model without TOL is
 * stable. So the plugin asks the engine for the tables it can produce
 * reliably and works tolerance and VIF out itself: with k predictors,
 * tolerance_k = 1 - R²_k from regressing x_k on the other predictors,
 * VIF_k = 1 / tolerance_k.
 */

/** Least squares through the normal equations, with an intercept column. */
function solveNormalEquations(columns, y) {
  const k = columns.length + 1
  const matrix = Array.from({ length: k }, () => new Array(k).fill(0))
  const vector = new Array(k).fill(0)
  const n = y.length
  for (let i = 0; i < k; i += 1) {
    const left = i === 0 ? null : columns[i - 1]
    for (let j = 0; j < k; j += 1) {
      const right = j === 0 ? null : columns[j - 1]
      let sum = 0
      for (let row = 0; row < n; row += 1) {
        sum += (left === null ? 1 : left[row]) * (right === null ? 1 : right[row])
      }
      matrix[i][j] = sum
    }
    let sumY = 0
    for (let row = 0; row < n; row += 1) sumY += (left === null ? 1 : left[row]) * y[row]
    vector[i] = sumY
  }
  return solve(matrix, vector, { relative: true, nullOnSingular: true })
}

/**
 * R² of `y` on `columns` plus an intercept, computed by projecting onto the
 * column space instead of solving the normal equations.
 *
 * The normal equations cannot answer this when the other predictors are
 * themselves collinear: the system is singular, yet the projection — and hence
 * 1 − R² — is perfectly well defined. Solving them anyway marked every
 * predictor 0.000/∞, including variables that carry independent information.
 *
 * Returns `{ r2, relative }`, `relative` being ||residual|| / ||y − mean||:
 * near 0 means y lies in the span of the others (true tolerance 0), and a
 * healthy value means the tolerance is genuinely estimable. `null` when y is
 * constant, where R² has no meaning.
 */
function projectionFit(columns, y) {
  const n = y.length
  const average = mean(y)
  let total = 0
  for (const value of y) total += (value - average) ** 2
  if (!(total > 0)) return null
  // Modified Gram–Schmidt with re-orthogonalisation: numerically stable enough
  // for the near-collinear cases that matter here, and it degrades to a basis
  // of the actual column space when columns are exact duplicates.
  const basis = []
  const addVector = (v) => {
    let vector = v.slice()
    let norm0 = 0
    for (const value of vector) norm0 += value * value
    norm0 = Math.sqrt(norm0)
    if (norm0 === 0) return
    for (let pass = 0; pass < 2; pass += 1) {
      for (const q of basis) {
        let dot = 0
        for (let i = 0; i < n; i += 1) dot += vector[i] * q[i]
        for (let i = 0; i < n; i += 1) vector[i] -= dot * q[i]
      }
    }
    let norm = 0
    for (const value of vector) norm += value * value
    norm = Math.sqrt(norm)
    if (norm <= 1e-11 * norm0) return
    basis.push(vector.map((value) => value / norm))
  }
  addVector(new Array(n).fill(1))
  for (const column of columns) addVector(column)
  let residual = 0
  for (let row = 0; row < n; row += 1) {
    let fitted = 0
    for (const q of basis) fitted += q[row] * dot(q, y)
    residual += (y[row] - fitted) ** 2
  }
  const r2 = Math.max(0, Math.min(1, 1 - residual / total))
  return { r2, relative: Math.sqrt(residual / total) }
}

export function formatDiagnostic(value) {
  if (!Number.isFinite(value)) return '—'
  if (value >= 100) return value.toFixed(1)
  return value.toFixed(3)
}

/**
 * Tolerance and VIF for every predictor in the model.
 *
 * Returns `{ title, matrix, notes }` shaped like the other tables the plugin
 * builds, or null when the model has too few usable cases.
 */
export function collinearityTable(dataset, options = {}) {
  const dependent = options.dependent
  const independents = Array.isArray(options.independents) ? options.independents : []
  if (!dataset || !dependent || independents.length === 0) return null
  const index = (name) => dataset.variables.findIndex((variable) => variable.name === name)
  const dependentIndex = index(dependent)
  if (dependentIndex < 0) return null
  const columns = []
  const names = []
  const labels = []
  for (const name of independents) {
    const at = index(name)
    if (at < 0) continue
    const variable = dataset.variables[at]
    if (variable.type !== 'numeric') continue
    columns.push([])
    names.push(name)
    labels.push(variable.label || name)
    void at
  }
  if (columns.length === 0) return null
  const yValues = []
  const usable = []
  for (const row of dataset.rows) {
    const value = row[dependentIndex]
    if (value === null || value === undefined) continue
    if (isUserMissing(dataset.variables[dependentIndex], value)) continue
    const values = []
    let complete = true
    for (const name of names) {
      const at = index(name)
      const cell = row[at]
      if (cell === null || cell === undefined) { complete = false; break }
      // The same missing-value codes the table builder drops: a 999 kept here
      // moved the tolerance from 0.911 to 0.728.
      if (isUserMissing(dataset.variables[at], cell)) { complete = false; break }
      values.push(Number(cell))
    }
    if (!complete) continue
    if (!values.every((entry) => Number.isFinite(entry))) continue
    yValues.push(Number(value))
    usable.push(values)
  }
  if (usable.length <= names.length + 1) {
    return {
      title: '共线性诊断（插件计算）',
      matrix: [['变量', '容忍度', 'VIF'], ...labels.map((label) => [label, '—', '—'])],
      notes: [`有效个案 ${usable.length} 例，不足以估计 ${names.length} 个预测变量的容忍度（至少要 ${names.length + 2} 例）`],
    }
  }
  for (let col = 0; col < names.length; col += 1) {
    columns[col] = usable.map((values) => values[col])
  }
  const matrix = [['变量', '容忍度', 'VIF']]
  const notes = []
  if (names.length === 1) {
    notes.push('模型只有一个预测变量，容忍度恒为 1、VIF 恒为 1；PSPP 自己在这种情况下会打印 +Infinit 或 NaN')
  }
  // When two *other* predictors are perfectly correlated, every tolerance in the
  // model collapses to 0 — including the predictors that are themselves fine.
  // Naming the pair is what tells the user which variable to drop; without it
  // the whole table just says "完全共线" on every row and blames the wrong one.
  const pairNotes = []
  const constantNotes = []
  // One constant predictor reaches this function from two directions: its own
  // row (projectionFit returns null) and every pair it forms. Pushing the note
  // from both ends printed the same sentence up to N times.
  const constantSeen = new Set()
  const noteConstant = (label) => {
    if (constantSeen.has(label)) return
    constantSeen.add(label)
    constantNotes.push(`${label} 是常数（所有个案取值相同），容忍度无法定义：先把它从模型里去掉`)
  }
  for (let left = 0; left < names.length; left += 1) {
    for (let right = left + 1; right < names.length; right += 1) {
      const a = columns[left]
      const b = columns[right]
      const avgA = mean(a)
      const avgB = mean(b)
      let sxy = 0
      let sxx = 0
      let syy = 0
      for (let row = 0; row < a.length; row += 1) {
        sxy += (a[row] - avgA) * (b[row] - avgB)
        sxx += (a[row] - avgA) ** 2
        syy += (b[row] - avgB) ** 2
      }
      if (sxx === 0 || syy === 0) {
        noteConstant(sxx === 0 ? labels[left] : labels[right])
        continue
      }
      const r = sxy / Math.sqrt(sxx * syy)
      if (Math.abs(r) >= 1 - 1e-9) {
        pairNotes.push(`${labels[left]} 与 ${labels[right]} 完全相关（r = ${r.toFixed(3)}），两者的容忍度都会是 0：先删掉其中一个`)
      }
    }
  }
  for (let col = 0; col < names.length; col += 1) {
    const others = columns.filter((_, at) => at !== col)
    if (others.length === 0) {
      matrix.push([labels[col], '1.000', '1.000'])
      continue
    }
    const fit = projectionFit(others, columns[col])
    if (fit === null) {
      // A constant predictor cannot be regressed on anything: tolerance is
      // undefined rather than zero, and saying 0 would invite the user to drop
      // a variable the model needs.
      matrix.push([labels[col], '—', '—'])
      noteConstant(labels[col])
      continue
    }
    if (fit.relative <= 1e-9) {
      // The variable lies in the span of the others: tolerance really is 0.
      matrix.push([labels[col], '0.000', '∞'])
      continue
    }
    const tolerance = Math.max(0, 1 - fit.r2)
    matrix.push([
      labels[col],
      formatDiagnostic(tolerance),
      tolerance <= 1e-9 ? '∞' : formatDiagnostic(1 / tolerance),
    ])
  }
  notes.push(...constantNotes)
  notes.push(...pairNotes)
  notes.push('容忍度 = 1 − R²（该预测变量对其余预测变量回归）；VIF = 1 / 容忍度。容忍度 < 0.1（VIF > 10）通常认为存在明显共线性')
  if (!matrix.slice(1).some((row) => row[1] !== '—')) {
    notes.push('数据不足以估计共线性，所有单元格为「—」')
  }
  return { title: '共线性诊断（插件计算）', matrix, notes }
}

/**
 * Durbin-Watson for the same model the engine just fitted.
 *
 * PSPP's REGRESSION prints no DW at all, and its /SAVE only offers PED/RESID,
 * so the statistic is computed here from residuals in case order. Case order
 * matters: after a SORT the number describes the sorted file, which is why the
 * note says so out loud.
 */
/**
 * Orthonormal basis of the column space of [1, ...columns], built the same way
 * as in projectionFit. Leverage is the diagonal of the hat matrix, and with an
 * orthonormal basis Q it is simply sum_q q_i² — which stays correct when the
 * predictors are collinear, where inverting X'X is not.
 */
function hatDiagonal(columns, n) {
  const basis = []
  const add = (v) => {
    const vector = v.slice()
    let norm0 = 0
    for (const value of vector) norm0 += value * value
    norm0 = Math.sqrt(norm0)
    if (norm0 === 0) return
    for (let pass = 0; pass < 2; pass += 1) {
      for (const q of basis) {
        let projection = 0
        for (let i = 0; i < n; i += 1) projection += vector[i] * q[i]
        for (let i = 0; i < n; i += 1) vector[i] -= projection * q[i]
      }
    }
    let norm = 0
    for (const value of vector) norm += value * value
    norm = Math.sqrt(norm)
    if (norm <= 1e-11 * norm0) return
    basis.push(vector.map((value) => value / norm))
  }
  add(new Array(n).fill(1))
  for (const column of columns) add(column)
  const hat = new Array(n).fill(0)
  for (const q of basis) {
    for (let i = 0; i < n; i += 1) hat[i] += q[i] * q[i]
  }
  return { hat, rank: basis.length }
}

/**
 * Influence diagnostics the engine cannot print: PSPP's `/SAVE=` accepts only
 * PRED RESID (probed: "expecting PRED or RESID"), so leverage, Cook's D and the
 * Mahalanobis distance of the predictor vector are computed here.
 */
export function influenceTable(dataset, options = {}) {
  const dependent = options.dependent
  const independents = Array.isArray(options.independents) ? options.independents : []
  if (!dataset || !dependent || independents.length === 0) return null
  const index = (name) => dataset.variables.findIndex((variable) => variable.name === name)
  const dependentIndex = index(dependent)
  if (dependentIndex < 0) return null
  const names = []
  const columns = []
  for (const name of independents) {
    const at = index(name)
    if (at < 0) continue
    const variable = dataset.variables[at]
    if (variable.type !== 'numeric') continue
    names.push({ name, at })
    columns.push([])
  }
  if (names.length === 0) return null
  const y = []
  const caseNumbers = []
  dataset.rows.forEach((row, rowIndex) => {
    const value = row[dependentIndex]
    if (value === null || value === undefined) return
    if (isUserMissing(dataset.variables[dependentIndex], value)) return
    const values = []
    for (const entry of names) {
      const cell = row[entry.at]
      if (cell === null || cell === undefined) return
      if (isUserMissing(dataset.variables[entry.at], cell)) return
      values.push(Number(cell))
    }
    if (!values.every((entry) => Number.isFinite(entry))) return
    y.push(Number(value))
    caseNumbers.push(rowIndex + 1)
    for (let col = 0; col < names.length; col += 1) columns[col].push(values[col])
  })
  const n = y.length
  if (n <= names.length + 1) return null
  const { hat, rank } = hatDiagonal(columns, n)
  if (rank < names.length + 1) return null
  const fit = solveNormalEquations(columns, y)
  if (!fit) return null
  const residuals = []
  let sse = 0
  for (let row = 0; row < n; row += 1) {
    let predicted = fit[0]
    for (let col = 0; col < names.length; col += 1) predicted += fit[col + 1] * columns[col][row]
    const residual = y[row] - predicted
    residuals.push(residual)
    sse += residual * residual
  }
  const p = rank
  const df = n - p
  const mse = sse / df
  if (!(mse >= 0)) return null
  // "Perfect fit" has to be judged relative to the spread of the dependent
  // variable: solving the normal equations leaves residuals around 1e-15 even
  // when the model reproduces the data exactly, and dividing those by a
  // likewise-tiny residual mean squares turns rounding noise into a Cook's D
  // that looks meaningful.
  const mean = y.reduce((total, value) => total + value, 0) / n
  const sst = y.reduce((total, value) => total + (value - mean) ** 2, 0)
  const perfectFit = !(mse > 0) || sse <= Number.EPSILON * Math.max(sst, 1) * n
  const rows = []
  const cookLimit = 4 / n
  const leverageLimit = (2 * p) / n
  for (let row = 0; row < n; row += 1) {
    const h = Math.min(0.999999, Math.max(0, hat[row]))
    const denominator = (1 - h) ** 2
    // A perfect fit leaves the residual variance at zero, so Cook's D has no
    // denominator to stand on: report it as undefined instead of inventing a
    // leverage flag (the leverage itself is fine and still shown).
    const cook = perfectFit || denominator <= 0
      ? null
      : (residuals[row] ** 2 * h) / (p * mse * denominator)
    // With an intercept in the model, the leverage and the Mahalanobis distance
    // of the predictor vector are the same thing up to an affine map.
    const mahalanobis = Math.sqrt(Math.max(0, (n - 1) * (h - 1 / n)))
    const flags = []
    if (cook == null) flags.push(perfectFit ? '完美拟合，Cook D 无定义' : '杠杆等于 1，Cook D 无定义')
    else if (cook > cookLimit) flags.push('Cook D 超 4/n')
    if (h > (3 * p) / n) flags.push('高杠杆')
    rows.push({ case: caseNumbers[row], hat: h, cook, mahalanobis, flag: flags.join('、') })
  }
  const ranked = rows.slice().sort((left, right) => (right.cook ?? -1) - (left.cook ?? -1))
  const shown = ranked.slice(0, 20)
  const matrix = [['个案号', '杠杆值', 'Cook D', "Mahalanobis 距离", '标记']]
  for (const entry of shown) {
    matrix.push([
      String(entry.case),
      entry.hat.toFixed(4),
      Number.isFinite(entry.cook) ? entry.cook.toFixed(4) : '—',
      entry.mahalanobis.toFixed(3),
      entry.flag || '',
    ])
  }
  const flagged = rows.filter((entry) => entry.cook > cookLimit).length
  const notes = [
    `按 Cook's D 从大到小列出前 ${shown.length} 个个案（共 ${n} 个有效个案、${names.length} 个预测变量）`,
    `判据：Cook's D > 4/n = ${cookLimit.toFixed(4)} 视为强影响点（这里 ${flagged} 个）；杠杆值 > 2p/n = ${leverageLimit.toFixed(4)} 提示高杠杆，> 3p/n = ${((3 * p) / n).toFixed(4)} 则更高`,
    "PSPP 的 /SAVE= 只认 PRED 与 RESID，杠杆值、Cook's D 与 Mahalanobis 距离由插件按帽子矩阵算；Mahalanobis 距离只针对预测变量本身（n−1)(h−1/n) 的开方",
    '个案号从 1 起、按数据文件当前行序；改了排序后这些编号要重算',
  ]
  return { title: "影响诊断（插件计算）", matrix, notes, n, flagged, cookLimit, forTable: names.length }
}

const SAVIN_WHITE_5 = [
  [15, 1.077, 1.361, 0.946, 1.543, 0.814, 1.75, 0.685, 1.977, 0.562, 2.22],
  [16, 1.106, 1.371, 0.982, 1.539, 0.857, 1.728, 0.734, 1.935, 0.615, 2.157],
  [17, 1.133, 1.381, 1.015, 1.536, 0.897, 1.71, 0.779, 1.9, 0.664, 2.104],
  [18, 1.158, 1.391, 1.046, 1.535, 0.933, 1.696, 0.82, 1.872, 0.71, 2.06],
  [19, 1.18, 1.401, 1.074, 1.536, 0.967, 1.685, 0.859, 1.848, 0.752, 2.023],
  [20, 1.201, 1.411, 1.1, 1.537, 0.998, 1.676, 0.894, 1.828, 0.792, 1.991],
  [21, 1.221, 1.42, 1.125, 1.538, 1.026, 1.669, 0.927, 1.812, 0.829, 1.964],
  [22, 1.239, 1.429, 1.147, 1.541, 1.053, 1.664, 0.958, 1.797, 0.863, 1.94],
  [23, 1.257, 1.437, 1.168, 1.543, 1.078, 1.66, 0.986, 1.785, 0.895, 1.92],
  [24, 1.273, 1.446, 1.188, 1.546, 1.101, 1.656, 1.013, 1.775, 0.925, 1.902],
  [25, 1.288, 1.454, 1.206, 1.55, 1.123, 1.654, 1.038, 1.767, 0.953, 1.886],
  [26, 1.302, 1.461, 1.224, 1.553, 1.143, 1.652, 1.062, 1.759, 0.979, 1.873],
  [27, 1.316, 1.469, 1.24, 1.556, 1.162, 1.651, 1.084, 1.753, 1.004, 1.861],
  [28, 1.328, 1.476, 1.255, 1.56, 1.181, 1.65, 1.104, 1.747, 1.028, 1.85],
  [29, 1.341, 1.483, 1.27, 1.563, 1.198, 1.65, 1.124, 1.743, 1.05, 1.841],
  [30, 1.352, 1.489, 1.284, 1.567, 1.214, 1.65, 1.143, 1.739, 1.071, 1.833],
  [31, 1.363, 1.496, 1.297, 1.57, 1.229, 1.65, 1.16, 1.735, 1.09, 1.825],
  [32, 1.373, 1.502, 1.309, 1.574, 1.244, 1.65, 1.177, 1.732, 1.109, 1.819],
  [33, 1.383, 1.508, 1.321, 1.577, 1.258, 1.651, 1.193, 1.73, 1.127, 1.813],
  [34, 1.393, 1.514, 1.333, 1.58, 1.271, 1.652, 1.208, 1.728, 1.144, 1.808],
  [35, 1.402, 1.519, 1.343, 1.584, 1.283, 1.653, 1.222, 1.726, 1.16, 1.803],
  [36, 1.411, 1.525, 1.354, 1.587, 1.295, 1.654, 1.236, 1.724, 1.175, 1.799],
  [37, 1.419, 1.53, 1.364, 1.59, 1.307, 1.655, 1.249, 1.723, 1.19, 1.795],
  [38, 1.427, 1.535, 1.373, 1.594, 1.318, 1.656, 1.261, 1.722, 1.204, 1.792],
  [39, 1.435, 1.54, 1.382, 1.597, 1.328, 1.658, 1.273, 1.722, 1.218, 1.789],
  [40, 1.442, 1.544, 1.391, 1.6, 1.338, 1.659, 1.285, 1.721, 1.23, 1.786],
  [45, 1.475, 1.566, 1.43, 1.615, 1.383, 1.666, 1.336, 1.72, 1.287, 1.776],
  [50, 1.503, 1.585, 1.462, 1.628, 1.421, 1.674, 1.378, 1.721, 1.335, 1.771],
  [55, 1.528, 1.601, 1.49, 1.641, 1.452, 1.681, 1.414, 1.724, 1.374, 1.768],
  [60, 1.549, 1.616, 1.514, 1.652, 1.48, 1.689, 1.444, 1.727, 1.408, 1.767],
  [65, 1.567, 1.629, 1.536, 1.662, 1.503, 1.696, 1.471, 1.731, 1.438, 1.767],
  [70, 1.583, 1.641, 1.554, 1.672, 1.525, 1.703, 1.494, 1.735, 1.464, 1.768],
  [75, 1.598, 1.652, 1.571, 1.68, 1.543, 1.709, 1.515, 1.739, 1.487, 1.77],
  [80, 1.611, 1.662, 1.586, 1.688, 1.56, 1.715, 1.534, 1.743, 1.507, 1.772],
  [85, 1.624, 1.671, 1.6, 1.696, 1.575, 1.721, 1.55, 1.747, 1.525, 1.774],
  [90, 1.635, 1.679, 1.612, 1.703, 1.589, 1.726, 1.566, 1.751, 1.542, 1.776],
  [95, 1.645, 1.687, 1.623, 1.709, 1.602, 1.732, 1.579, 1.755, 1.557, 1.778],
  [100, 1.654, 1.694, 1.634, 1.715, 1.613, 1.736, 1.592, 1.758, 1.571, 1.78],
];

function savinWhiteBounds(n, k) {
  if (k < 1 || k > 5 || n < 15 || n > 100) return null;
  const exact = SAVIN_WHITE_5.find((row) => row[0] === n);
  if (exact) return { low: exact[2 * k - 1], high: exact[2 * k], interpolated: false };
  const lower = [...SAVIN_WHITE_5].reverse().find((row) => row[0] < n);
  const upper = SAVIN_WHITE_5.find((row) => row[0] > n);
  if (!lower || !upper) return null;
  const share = (n - lower[0]) / (upper[0] - lower[0]);
  const blend = (index) => lower[index] + (upper[index] - lower[index]) * share;
  return { low: blend(2 * k - 1), high: blend(2 * k), interpolated: true };
}


export function durbinWatsonTable(dataset, options = {}) {
  const dependent = options.dependent
  const independents = Array.isArray(options.independents) ? options.independents : []
  if (!dataset || !dependent || independents.length === 0) return null
  const index = (name) => dataset.variables.findIndex((variable) => variable.name === name)
  const dependentIndex = index(dependent)
  if (dependentIndex < 0) return null
  const names = []
  const columns = []
  for (const name of independents) {
    const at = index(name)
    if (at < 0) continue
    const variable = dataset.variables[at]
    if (variable.type !== 'numeric') continue
    names.push({ name, at, label: variable.label || name })
    columns.push([])
  }
  if (names.length === 0) return null
  const yValues = []
  for (const row of dataset.rows) {
    const value = row[dependentIndex]
    if (value === null || value === undefined) continue
    if (isUserMissing(dataset.variables[dependentIndex], value)) continue
    const values = []
    let complete = true
    for (const entry of names) {
      const cell = row[entry.at]
      if (cell === null || cell === undefined) { complete = false; break }
      if (isUserMissing(dataset.variables[entry.at], cell)) { complete = false; break }
      values.push(Number(cell))
    }
    if (!complete) continue
    if (!values.every((candidate) => Number.isFinite(candidate))) continue
    yValues.push(Number(value))
    for (let col = 0; col < names.length; col += 1) columns[col].push(values[col])
  }
  if (yValues.length <= names.length + 1) return null
  const fit = solveNormalEquations(columns, yValues)
  if (!fit) return null
  const residuals = []
  for (let row = 0; row < yValues.length; row += 1) {
    let predicted = fit[0]
    for (let col = 0; col < names.length; col += 1) predicted += fit[col + 1] * columns[col][row]
    residuals.push(yValues[row] - predicted)
  }
  let numerator = 0
  for (let row = 1; row < residuals.length; row += 1) {
    const delta = residuals[row] - residuals[row - 1]
    numerator += delta * delta
  }
  let denominator = 0
  for (const value of residuals) denominator += value * value
  if (!(denominator > 0)) return null
  const dw = numerator / denominator
  const n = residuals.length
  const k = names.length
  const notes = [
    `DW = ${dw.toFixed(3)}（n = ${n}，预测变量 ${k} 个）；PSPP 不打印这个统计量，这里是按残差在数据顺序上自算的`,
    'DW 只有落在 0–4 之间才有意义：接近 2 表示没有一阶自相关，接近 0 表示正自相关，接近 4 表示负自相关',
    '顺序按数据文件当前的行序；如果刚做过排序，这个数字描述的是排序后的顺序',
  ]
  const bounds = savinWhiteBounds(n, k)
  if (n < 15) {
    // The Savin-White bounds below are tabulated from n = 15 up; quoting them
    // for a dozen cases would dress up a number the table does not cover.
    notes.push(`n = ${n} 小于 15，界限表不适用：只能看数值本身（2 附近无自相关，靠近 0 正自相关，靠近 4 负自相关）`)
  } else if (bounds) {
    const { low, high } = bounds
    const verdict = dw < low ? '小于 5% 下限，存在正自相关的迹象'
      : dw <= high ? '落在下侧不确定区间'
      : dw < 4 - high ? '落在无自相关区间'
      : dw <= 4 - low ? '落在上侧不确定区间'
      : '大于 4−下限，存在负自相关的迹象'
    const how = bounds.interpolated ? '（按相邻 n 的表值线性插值）' : ''
    notes.push(`n = ${n}、${k} 个预测变量对应的 5% 界限约为 ${low.toFixed(3)} / ${high.toFixed(3)}${how}：DW ${dw.toFixed(3)} ${verdict}`)
  } else {
    notes.push(`5% 界限表只覆盖 n = 15–100、预测变量 1–5 个；这里 n = ${n}、${k} 个预测变量超出表范围，不引用界限`)
  }
  return {
    title: 'Durbin-Watson（插件计算）',
    matrix: [['统计量', '值'], ['Durbin-Watson', dw.toFixed(3)], ['个案数', String(n)], ['预测变量数', String(k)]],
    notes,
  }
}

/**
 * Residual diagnostics the engine does not draw.
 *
 * PSPP prints the numbers but no plots, so the two pictures SPSS offers on its
 * Linear Regression → Plots tab are drawn here from the same least-squares fit
 * the other diagnostics use: residuals against fitted values (is the spread
 * even?), and a normal P-P plot of the standardised residuals (are they normal?).
 * Both are plain scatter models, so they go through the same renderer as every
 * other chart and can be exported or put in a report book like any chart.
 */
export function regressionPlots(dataset, options = {}) {
  const dependent = options.dependent
  const independents = Array.isArray(options.independents) ? options.independents : []
  if (!dataset || !dependent || independents.length === 0) return []
  const index = (name) => dataset.variables.findIndex((variable) => variable.name === name)
  const dependentIndex = index(dependent)
  if (dependentIndex < 0) return []
  const names = []
  const columns = []
  for (const name of independents) {
    const at = index(name)
    if (at < 0) continue
    if (dataset.variables[at].type !== 'numeric') continue
    names.push({ name, at })
    columns.push([])
  }
  if (names.length === 0) return []
  const y = []
  dataset.rows.forEach((row) => {
    const value = row[dependentIndex]
    if (value === null || value === undefined) return
    if (isUserMissing(dataset.variables[dependentIndex], value)) return
    const values = []
    for (const entry of names) {
      const cell = row[entry.at]
      if (cell === null || cell === undefined) return
      if (isUserMissing(dataset.variables[entry.at], cell)) return
      values.push(Number(cell))
    }
    if (!values.every((entry) => Number.isFinite(entry))) return
    y.push(Number(value))
    for (let col = 0; col < names.length; col += 1) columns[col].push(values[col])
  })
  const n = y.length
  if (n <= names.length + 1) return []
  const fit = solveNormalEquations(columns, y)
  if (!fit) return []
  const fitted = []
  const residuals = []
  let sse = 0
  for (let row = 0; row < n; row += 1) {
    let predicted = fit[0]
    for (let col = 0; col < names.length; col += 1) predicted += fit[col + 1] * columns[col][row]
    const residual = y[row] - predicted
    fitted.push(predicted)
    residuals.push(residual)
    sse += residual * residual
  }
  const df = n - (names.length + 1)
  const mse = df > 0 ? sse / df : 0
  const plots = []
  if (mse > 0) {
    plots.push({
      kind: 'scatter',
      title: `${dependent} 的残差散点图`,
      xLabel: '未标准化预测值',
      yLabel: '未标准化残差',
      points: fitted.map((value, at) => [round4(value), round4(residuals[at])]),
      zeroLine: true,
    })
    const root = Math.sqrt(mse)
    const z = residuals.map((value) => value / root).sort((left, right) => left - right)
    // Expected cumulative probability of the i-th order statistic, against the
    // observed one; the diagonal is what "perfectly normal" would look like.
    const points = z.map((value, at) => [round4(normalCdf(value)), round4((at + 0.5) / z.length)])
    plots.push({
      kind: 'scatter',
      title: `${dependent} 的标准化残差正态 P-P 图`,
      xLabel: '期望累积概率',
      yLabel: '实测累积概率',
      points,
      diagonal: true,
    })
  }
  return plots
}
