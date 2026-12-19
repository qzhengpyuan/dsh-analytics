/**
 * Confidence interval for the difference of two proportions, which PSPP prints
 * only for the odds ratio and the relative risk (its "Risk Estimate" table), and
 * never for the risk difference.
 *
 * The method is Newcombe's hybrid score (his "method 10"): each proportion gets
 * a Wilson score interval, and the two are combined into an interval for the
 * difference by adding the squared distances to the point estimate in
 * quadrature. Newcombe (1998, Stat Med 17:857-872) shows it keeps close to the
 * nominal coverage at the small counts a 2×2 table usually has, without the
 * conservatism of an exact unconditional interval — and unlike the Wald
 * interval it does not collapse to a point when a cell is empty.
 */

import { normalQuantile } from './dist.js'

export { normalQuantile }

/** Wilson score interval for one proportion, the building block of method 10. */
export function wilsonInterval(successes, total, z) {
  if (!(total > 0)) return null
  const p = successes / total
  const z2 = z * z
  const denominator = 1 + z2 / total
  const centre = p + z2 / (2 * total)
  const spread = z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))
  return {
    p,
    low: Math.max(0, (centre - spread) / denominator),
    high: Math.min(1, (centre + spread) / denominator),
  }
}

/**
 * Newcombe's hybrid score interval (method 10) for p1 − p2.
 *
 * @param {number} first successes in group 1
 * @param {number} firstTotal cases in group 1
 * @param {number} second successes in group 2
 * @param {number} secondTotal cases in group 2
 * @param {number} level confidence level, 0.90 / 0.95 / 0.99
 */
export function riskDifferenceCi(first, firstTotal, second, secondTotal, level = 0.95) {
  if (!(firstTotal > 0) || !(secondTotal > 0)) return null
  const z = normalQuantile(1 - (1 - level) / 2)
  if (!z) return null
  const left = wilsonInterval(first, firstTotal, z)
  const right = wilsonInterval(second, secondTotal, z)
  if (!left || !right) return null
  const difference = left.p - right.p
  // The distance from each point estimate to its own interval edge, added in
  // quadrature: that is what makes the interval behave at empty cells.
  const shift = Math.sqrt((left.p - left.low) ** 2 + (right.high - right.p) ** 2)
  const other = Math.sqrt((left.high - left.p) ** 2 + (right.p - right.low) ** 2)
  return {
    difference,
    low: Math.max(-1, difference - shift),
    high: Math.min(1, difference + other),
    level,
    z,
    first: { p: left.p, low: left.low, high: left.high, total: firstTotal },
    second: { p: right.p, low: right.low, high: right.high, total: secondTotal },
  }
}

/** `wave=1「第一波」` for one side of the crosstab, or null when nothing is known. */
function describeCategory(part) {
  if (part === null || part === undefined) return null
  if (typeof part === 'string') return part.trim() || null
  const name = String(part.name ?? '').trim()
  const value = String(part.value ?? '').trim()
  const label = String(part.label ?? '').trim()
  const head = name && value ? `${name}=${value}` : (name || value)
  if (!head) return label || null
  // PSPP 交叉表在变量有值标签时打的是标签、没有时打的是取值；两个都拿到了才
  // 同时写，避免 `wave=1「1」` 这种把取值当标签的重复。
  if (label && label !== head && label !== value) return `${head}「${label}」`
  return head
}

/** `第 2 行（女）`, falling back to the bare position when there is no label. */
function describeRowCategory(part, index) {
  if (typeof part === 'string') {
    const text = part.trim()
    return text ? `第 ${index} 行（${text}）` : `第 ${index} 行`
  }
  if (part === null || part === undefined) return `第 ${index} 行`
  // 行的括号里只要类别值（男/女），不要再带一遍 `g=1`：事件列已经点了变量名。
  const text = String(part.label ?? '').trim() || String(part.value ?? '').trim()
  return text ? `第 ${index} 行（${text}）` : `第 ${index} 行`
}

/**
 * The sentence appended to the crosstab: the difference and its interval.
 *
 * `options.label` keeps the old free-form wording. The structured form names the
 * event column and both rows, because PSPP's own "Risk Estimate" table is per
 * column ("For cohort wave = 1") while this note is per row: without the real
 * category values the two look like they disagree.
 */
export function describeRiskDifference(result, options = {}) {
  if (!result) return null
  const percent = Math.round(result.level * 100)
  const fixed = (value) => value.toFixed(3)
  const event = describeCategory(options.event)
  const structured = Boolean(event) || (options.event !== undefined && options.event !== null)
  // With a structured event, the event column is written even when its label is
  // missing: "第 1 列" at least tells the reader which one was used.
  const subject = structured
    ? `事件列 = ${event ?? '第 1 列'}；${describeRowCategory(options.rows?.[0], 1)} − ${describeRowCategory(options.rows?.[1], 2)}`
    : (options.label ?? '第 1 行 − 第 2 行')
  const sentence = `风险差（插件计算）：${subject} = ${fixed(result.difference)}（${fixed(result.first.p)} − ${fixed(result.second.p)}），`
    + `${percent}% 置信区间 ${fixed(result.low)} ~ ${fixed(result.high)}（Newcombe 混合得分法，各比例的区间用 Wilson 得分法）`
  const mirror = describeRiskMirror(options.other)
  return mirror ? `${sentence}；${mirror}` : sentence
}

/**
 * Why the note is a difference and not a ratio: swapping which column counts as
 * the event flips the sign and mirrors the interval, so a reader comparing it
 * with PSPP's per-cohort rows is not looking at a contradiction.
 */
export function describeRiskMirror(other) {
  if (other === null || other === undefined) return null
  const text = describeCategory(other)
  if (!text) return '把事件列换成另一列时差值是相反数，区间关于 0 对称'
  // `wave=2` then `时` needs a space to stay readable; `wave=2「第二波」时` does not.
  const spacer = /[\x21-\x7e]$/.test(text) ? ' ' : ''
  return `把事件列换成 ${text}${spacer}时差值是相反数，区间关于 0 对称`
}
