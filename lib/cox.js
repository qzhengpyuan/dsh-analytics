import { chiSquareP } from './tables.js'
import { invert, solve } from './linalg.js'
import { columnOf, numeric, round, valueOf, zeros, zeroMatrix } from './util.js'

/**
 * Cox proportional-hazards regression, computed inside the plugin.
 *
 * PSPP 2.1.3 answers "not yet implemented" for COXREG, so the partial
 * likelihood is maximised here: Newton–Raphson on the Breslow approximation for
 * tied event times. The score statistic at β = 0 is the log-rank statistic when
 * there is a single binary covariate, which `test/cox.mjs` uses as an
 * independent check of the machinery.
 */

export function computeCox(dataset, options = {}) {
  const rows = dataset.rows ?? []
  const variables = dataset.variables ?? []
  const timeVariable = variables.find((variable) => variable.name === options.time)
  if (!timeVariable) throw new Error(`没有这个变量：${options.time}`)
  if (!numeric(timeVariable)) throw new Error(`生存时间要求数值变量：${options.time} 是文本变量`)
  const eventVariable = variables.find((variable) => variable.name === options.event)
  if (!eventVariable) throw new Error(`没有这个变量：${options.event}`)
  if (!numeric(eventVariable)) {
    throw new Error(`事件指示变量要求数值（0 = 删失，非 0 = 事件）：${options.event} 是文本变量`)
  }
  const names = Array.isArray(options.covariates) ? options.covariates.map(String) : []
  if (names.length === 0) throw new Error('Cox 回归至少要一个协变量')
  if (names.length > 10) throw new Error('一次最多 10 个协变量：再多就该先做变量筛选，而不是硬塞进一个模型')
  const covariates = names.map((name) => {
    const variable = variables.find((entry) => entry.name === name)
    if (!variable) throw new Error(`没有这个变量：${name}`)
    if (!numeric(variable)) {
      throw new Error(`Cox 回归目前只收数值协变量：${name} 是分类变量，先用「转换 → 重新编码成不同变量」造哑变量`)
    }
    return { name, variable, index: columnOf(dataset, name) }
  })
  const timeIndex = columnOf(dataset, options.time)
  const eventIndex = columnOf(dataset, options.event)
  // 分层（COXREG /STRATA）：每一层有自己的一整套风险集与基线风险，β 在各层之间
  // 共享。分层是处理「基线风险不同」的正确做法；把分层变量当协变量塞进去只会
  // 假设它的效应是比例风险，多数时候是错的。
  const strataVariable = options.strata ? variables.find((variable) => variable.name === options.strata) : null
  if (options.strata && !strataVariable) throw new Error(`没有这个变量：${options.strata}`)
  if (strataVariable && numeric(strataVariable) && Number(strataVariable.decimals ?? 0) > 0) {
    throw new Error(`分层变量要按类别取值：${strataVariable.name} 是有小数的数值变量（先分箱，或者在变量视图里改成名义变量）`)
  }
  const strataIndex = strataVariable ? columnOf(dataset, options.strata) : -1
  // 时依协变量（counting process）：给了 start 时，每一行是一个区间
  // (start, stop]，事件在 stop 处发生；同一行内协变量取值不变，但同一个个案
  // 可以占多行、每行给不同的协变量值 —— 这就是「协变量随时间变」。
  const startVariable = options.start ? variables.find((variable) => variable.name === options.start) : null
  if (options.start && !startVariable) throw new Error(`没有这个变量：${options.start}`)
  // 起始时间与生存时间填成同一列时，每一行都 start >= stop，会被全部剔掉，
  // 用户看到的却是「可用的个案太少」——真实原因必须在这一句里说清。
  if (options.start && options.start === options.time) {
    throw new Error(`起始时间不能与生存时间是同一个变量（${options.start}）：时依协变量要求每一行是一个区间，起始时间必须早于生存时间`)
  }
  if (startVariable && !numeric(startVariable)) {
    throw new Error(`起始时间要是数值变量：${options.start} 是文本变量（先转成数值）`)
  }
  const startIndex = startVariable ? columnOf(dataset, options.start) : -1
  const starts = []
  const times = []
  const events = []
  const design = []
  const strata = []
  // 被丢的行要按原因数出来：只说「可用的个案太少」等于让用户自己猜哪一列填错了。
  const dropped = { time: 0, start: 0, interval: 0, event: 0, covariate: 0, strata: 0 }
  for (const row of rows) {
    const time = valueOf(timeVariable, row[timeIndex])
    if (time === null || time <= 0) {
      dropped.time += 1
      continue
    }
    let startValue = 0
    if (startVariable) {
      const raw = valueOf(startVariable, row[startIndex])
      if (raw === null || raw < 0) {
        dropped.start += 1
        continue
      }
      if (!(raw < time)) {
        dropped.interval += 1
        continue
      }
      startValue = raw
    }
    const flag = valueOf(eventVariable, row[eventIndex])
    if (flag === null) {
      dropped.event += 1
      continue
    }
    const values = []
    let complete = true
    for (const covariate of covariates) {
      const value = valueOf(covariate.variable, row[covariate.index])
      if (value === null) {
        complete = false
        break
      }
      values.push(value)
    }
    if (!complete) {
      dropped.covariate += 1
      continue
    }
    let stratum = null
    if (strataVariable) {
      const raw = row[strataIndex]
      stratum = raw === null || raw === undefined || raw === '' ? null : String(raw)
      if (stratum === null) {
        dropped.strata += 1
        continue
      }
    }
    starts.push(startValue)
    times.push(time)
    events.push(Number(flag) !== 0)
    design.push(values)
    strata.push(stratum ?? '')
  }
  const count = times.length
  if (count < 5) {
    const why = [
      dropped.time ? `${dropped.time} 行生存时间缺失或不大于 0` : '',
      dropped.start ? `${dropped.start} 行起始时间缺失或为负` : '',
      dropped.interval ? `${dropped.interval} 行起始时间不早于生存时间` : '',
      dropped.event ? `${dropped.event} 行事件指示缺失` : '',
      dropped.covariate ? `${dropped.covariate} 行协变量有缺失` : '',
      dropped.strata ? `${dropped.strata} 行分层变量为空` : '',
    ].filter(Boolean)
    // 带上 start 以后「个案」与「行」不是一回事，这里说清数的是行。
    throw new Error(`能用的行太少：只剩 ${count} 行（Cox 回归至少要 5 行，时依协变量下同一案可以占多行）${why.length ? `；丢掉的行：${why.join('，')}` : ''}`)
  }
  const eventCount = events.filter(Boolean).length
  if (eventCount === 0) throw new Error('一次事件都没有发生：Cox 回归至少需要一次事件')
  const width = covariates.length

  // Centre the covariates: the partial likelihood is invariant to a shift, and
  // it keeps exp(η) away from overflow on a variable with a large scale.
  const means = Array.from({ length: width }, (_, column) => design.reduce((total, row) => total + row[column], 0) / count)
  const centered = design.map((row) => row.map((value, column) => value - means[column]))

  // 每个分层一组：风险集只在层内累加，层与层之间永不混。层内按事件时间从大到
  // 小走一遍，风险集单调增长，一次遍历就能累加出所有 s0/s1/s2。
  const stratumLabels = [...new Set(strata)].sort((left, right) => String(left).localeCompare(String(right), 'zh-Hans-CN'))
  if (strataVariable && stratumLabels.length < 2) {
    throw new Error(`分层变量 ${strataVariable.name} 只有一个取值（${stratumLabels[0] ?? '空'}）：要么去掉分层，要么换一个有多个类别的变量`)
  }
  if (stratumLabels.length > 20) {
    throw new Error(`分层太多了：${strataVariable?.name ?? ''} 有 ${stratumLabels.length} 个取值，最多 20 层（先合并类别）`)
  }
  const groups = stratumLabels.map((label) => {
    const byTime = new Map()
    const members = []
    for (let index = 0; index < count; index += 1) {
      if (strata[index] !== label) continue
      members.push(index)
      const time = times[index]
      const bucket = byTime.get(time) ?? { all: [], events: [] }
      bucket.all.push(index)
      if (events[index]) bucket.events.push(index)
      byTime.set(time, bucket)
    }
    // 时依协变量下风险集不是嵌套的（区间可以中途进来、也可以中途走），
    // 所以按事件时间逐个扫成员，而不是像固定协变量那样从大到小累加。
    const eventTimes = [...byTime.entries()]
      .filter(([, bucket]) => bucket.events.length > 0)
      .map(([time]) => time)
      .sort((left, right) => left - right)
    const eventCount = members.filter((index) => events[index]).length
    return {
      label,
      byTime,
      members,
      events: eventCount,
      eventTimes,
      times: [...byTime.keys()].sort((left, right) => right - left),
    }
  })
  // 一层一次事件都没有，它对偏似然没有任何贡献（风险集里没有死亡），留着只会
  // 让「层数」这个数字虚高；直接剔掉并在注文里点名。
  const emptyStrata = groups.filter((group) => group.events === 0).map((group) => group.label)
  const activeGroups = groups.filter((group) => group.events > 0)
  if (activeGroups.length === 0) throw new Error('每一层都没有事件：Cox 回归至少需要一次事件')

  const evaluate = (beta) => {
    const eta = centered.map((row) => row.reduce((total, value, column) => total + value * beta[column], 0))
    const weights = eta.map((value) => (Number.isFinite(value) ? Math.exp(Math.max(-700, Math.min(700, value))) : Number.NaN))
    let logLikelihood = 0
    const gradient = zeros(width)
    const information = zeroMatrix(width)
    // 风险集的累加器只在「同一次事件时间、同一层」内有效：换层必须清零，
    // 因为上一层的个案根本不在这一层的风险集里。
    const s1 = zeros(width)
    const s2 = zeroMatrix(width)
    let s0 = 0
    for (const group of activeGroups) {
      s0 = 0
      s1.fill(0)
      for (const line of s2) line.fill(0)
      if (startVariable) {
        // 计数过程：(start, stop] 里的人都在风险集里。
        for (const time of group.eventTimes) {
          s0 = 0
          s1.fill(0)
          for (const line of s2) line.fill(0)
          for (const index of group.members) {
            if (!(starts[index] < time && times[index] >= time)) continue
            const weight = weights[index]
            s0 += weight
            for (let row = 0; row < width; row += 1) {
              s1[row] += weight * centered[index][row]
              for (let column = 0; column < width; column += 1) {
                s2[row][column] += weight * centered[index][row] * centered[index][column]
              }
            }
          }
          const bucket = group.byTime.get(time)
          const deaths = bucket.events.length
          if (deaths === 0 || s0 <= 0) continue
          const mean = s1.map((value) => value / s0)
          logLikelihood += bucket.events.reduce((total, index) => total + eta[index], 0) - deaths * Math.log(s0)
          for (let row = 0; row < width; row += 1) {
            gradient[row] += bucket.events.reduce((total, index) => total + centered[index][row], 0) - deaths * mean[row]
            for (let column = 0; column < width; column += 1) {
              information[row][column] += deaths * (s2[row][column] / s0 - mean[row] * mean[column])
            }
          }
        }
        continue
      }
      for (const time of group.times) {
        const bucket = group.byTime.get(time)
        for (const index of bucket.all) {
          const weight = weights[index]
          s0 += weight
          for (let row = 0; row < width; row += 1) {
            s1[row] += weight * centered[index][row]
            for (let column = 0; column < width; column += 1) {
              s2[row][column] += weight * centered[index][row] * centered[index][column]
            }
          }
        }
        const deaths = bucket.events.length
        if (deaths === 0) continue
        const mean = s1.map((value) => value / s0)
        logLikelihood += bucket.events.reduce((total, index) => total + eta[index], 0) - deaths * Math.log(s0)
        for (let row = 0; row < width; row += 1) {
          gradient[row] += bucket.events.reduce((total, index) => total + centered[index][row], 0) - deaths * mean[row]
          for (let column = 0; column < width; column += 1) {
            information[row][column] += deaths * (s2[row][column] / s0 - mean[row] * mean[column])
          }
        }
      }
    }
    return { logLikelihood, gradient, information }
  }

  const nullFit = evaluate(zeros(width))
  let beta = zeros(width)
  let fit = nullFit
  let converged = false
  for (let iteration = 0; iteration < 30; iteration += 1) {
    fit = evaluate(beta)
    let delta
    try {
      delta = solve(fit.information, fit.gradient)
    } catch (error) {
      // Beta = 0 is the first step: if the information matrix is singular
      // there, the design itself is degenerate (collinear covariates) and no
      // amount of iteration will fix it. Later steps only fail when complete
      // separation pushes a coefficient towards infinity, and a table with a
      // warning beats no table at all.
      // 内层那句「矩阵是奇异的：变量之间完全共线…」与外层说的是同一件事，
      // 括进来会变成重复两遍，所以只把内层当作 cause 留着。
      if (iteration === 0) {
        const singular = new Error(`Cox 的方程是奇异的：协变量之间完全共线，或者某个协变量在事件上没有任何变化（换掉其中一个协变量，或者先把它的取值拉开）`)
        singular.cause = error
        throw singular
      }
      break
    }
    if (!delta.every(Number.isFinite)) break
    beta = beta.map((value, index) => value + delta[index])
    if (Math.max(...delta.map(Math.abs)) < 1e-9) {
      converged = true
      break
    }
  }
  fit = evaluate(beta)
  let inverseFailed = false
  const standardErrors = (() => {
    try {
      const inverse = invert(fit.information)
      const errors = inverse.map((row, index) => Math.sqrt(Math.max(0, row[index])))
      if (errors.some((value) => !Number.isFinite(value))) throw new Error('信息矩阵的逆不是有限数')
      return errors
    } catch {
      inverseFailed = true
      return new Array(width).fill(null)
    }
  })()

  const expOrNull = (value) => (Number.isFinite(value) && Math.abs(value) <= 700 ? Math.exp(value) : null)
  const coefficients = covariates.map((covariate, index) => {
    const estimate = beta[index]
    const se = standardErrors[index]
    const validSe = Number.isFinite(se) && se > 0
    const wald = validSe ? (estimate / se) ** 2 : Number.NaN
    const hazardRatio = expOrNull(estimate)
    const low = validSe ? expOrNull(estimate - 1.96 * se) : null
    const high = validSe ? expOrNull(estimate + 1.96 * se) : null
    return {
      name: covariate.name,
      b: round(estimate),
      se: validSe ? round(se) : null,
      wald: round(wald),
      p: Number.isFinite(wald) ? round(chiSquareP(wald, 1)) : null,
      hazardRatio: hazardRatio === null ? null : round(hazardRatio),
      ciLow: low === null ? null : round(low),
      ciHigh: high === null ? null : round(high),
    }
  })

  const likelihoodRatio = 2 * (fit.logLikelihood - nullFit.logLikelihood)
  const score = (() => {
    try {
      const inverse = invert(nullFit.information)
      return nullFit.gradient.reduce(
        (total, value, row) => total + value * inverse[row].reduce((sum, entry, column) => sum + entry * nullFit.gradient[column], 0),
        0,
      )
    } catch {
      return Number.NaN
    }
  })()
  const waldGlobal = (() => {
    try {
      const inverse = invert(fit.information)
      return beta.reduce((total, value, row) => total + value * inverse[row].reduce((sum, entry, column) => sum + entry * beta[column], 0), 0)
    } catch {
      return Number.NaN
    }
  })()

  const format = (value) => (Number.isFinite(value) ? round(value).toFixed(4) : '—')
  const formatP = (value) => {
    if (!Number.isFinite(value)) return '—'
    const rounded = round(value)
    return rounded < 0.001 ? '<0.001' : rounded.toFixed(3)
  }
  const matrix = [
    ['变量', 'B', '标准误', 'Wald', 'df', 'P', 'Exp(B)', '95% CI 下限', '95% CI 上限'],
    ...coefficients.map((entry) => [
      entry.name,
      format(entry.b),
      format(entry.se),
      format(entry.wald),
      '1',
      formatP(entry.p),
      format(entry.hazardRatio),
      format(entry.ciLow),
      format(entry.ciHigh),
    ]),
  ]
  const strataTable = strataVariable
    ? [
      ['分层', '个案', '事件', '删失'],
      ...groups.map((group) => [
        group.label,
        String(group.members.length),
        String(group.events),
        String(group.members.length - group.events),
      ]),
      ['合计', String(count), String(eventCount), String(count - eventCount)],
    ]
    : null
  const notes = [
    strataVariable
      ? `个案 ${count} 例，事件 ${eventCount} 例（删失 ${count - eventCount} 例），按 ${strataVariable.name} 分了 ${groups.length} 层${emptyStrata.length ? `（其中 ${emptyStrata.length} 层没有事件、不进似然）` : ''}：每一层有自己的风险集与基线风险，B 在各层之间共享。`
      : `个案 ${count} 例，事件 ${eventCount} 例（删失 ${count - eventCount} 例）；缺失值按整例剔除。`,
    `-2 对数似然 = ${(-2 * fit.logLikelihood).toFixed(4)}；似然比 χ² = ${format(likelihoodRatio)}（df = ${width}，P = ${formatP(chiSquareP(likelihoodRatio, width))}）。`,
    `得分检验 χ² = ${format(score)}（df = ${width}，P = ${formatP(chiSquareP(score, width))}）；Wald 检验 χ² = ${format(waldGlobal)}（df = ${width}，P = ${formatP(chiSquareP(waldGlobal, width))}）。`,
    '并列事件时间用 Breslow 近似；协变量在计算时已中心化，不影响 B 与 Exp(B)。',
  ]
  if (startVariable) {
    notes.push(`按计数过程拟合：每一行是区间 (${startVariable.name}, ${options.time}]，风险集只收「区间盖住这个时刻」的行，所以同一个案可以占多行、每行给不同的协变量取值 —— 这就是时依协变量。`)
    const skipped = [
      dropped.start ? `${dropped.start} 行起始时间缺失或为负` : '',
      dropped.interval ? `${dropped.interval} 行起始时间不早于生存时间` : '',
    ].filter(Boolean)
    if (skipped.length) {
      notes.push(`剔除的区间：${skipped.join('，')}（这些行整行不进似然）`)
    }
    notes.push('时依协变量下「个案数」一列没有意义：行数才是似然里的观测数；同一个个案换行时的协变量跳变被当成真实变化，不会做插值。')
  }
  if (strataVariable) {
    notes.push('分层的意义：它允许各层有各自的基线风险，而只假设协变量的效应（Exp(B)）在层间相同 —— 把分层变量当协变量放进模型是另一个假设，通常不对。')
    if (emptyStrata.length) notes.push(`有 ${emptyStrata.length} 层一次事件都没有（${emptyStrata.join('、')}），它们对偏似然没有贡献，已从拟合里去掉。`)
  }
  if (!converged) notes.push('注意：牛顿迭代 30 步没有收敛，系数可能不可靠（常见原因是协变量把事件完全分开）。')
  if (inverseFailed) notes.push('注意：信息矩阵求逆失败，标准误、Wald、P 与置信区间算不出来（表中记为「—」）；系数也可能不可靠。')
  if (covariates.length > 0 && means.some((mean) => !Number.isFinite(mean))) notes.push('注意：某个协变量的均值不是有限值，请检查数据。')

  return {
    title: startVariable ? `${options.time} 的 Cox 比例风险回归（时依协变量）` : `${options.time} 的 Cox 比例风险回归`,
    matrix,
    notes,
    strataTable,
    model: {
      strata: strataVariable ? groups.map((group) => ({ label: group.label, n: group.members.length, events: group.events })) : null,
      strataVariable: strataVariable?.name ?? null,
      start: startVariable?.name ?? null,
      rows: count,
      emptyStrata,
      n: count,
      events: eventCount,
      coefficients,
      logLikelihood: round(fit.logLikelihood),
      likelihoodRatio: round(likelihoodRatio),
      score: round(score),
      wald: round(waldGlobal),
      converged,
      inverseFailed,
    },
  }
}
