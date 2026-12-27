// 统计分布里要用的几个特殊函数：gamma、不完全 Beta、不完全 Gamma、正态的
// 累积与分位，以及 t 分布与 Welch 检验。新代码别再复制第二份。

/** log Γ(x)，Lanczos 近似（g=7，n=9，x>0 时相对误差 < 1e-13）。 */
export function lgamma(x) {
  const p = [0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7]
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x)
  const z = x - 1
  let sum = p[0]
  for (let index = 1; index < 9; index += 1) sum += p[index] / (z + index)
  const t = z + 7.5
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(sum)
}

const betaContinuedFraction = (a, b, x) => {
  const tiny = 1e-300
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < tiny) d = tiny
  d = 1 / d
  let h = d
  for (let m = 1; m <= 300; m += 1) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < tiny) d = tiny
    c = 1 + aa / c
    if (Math.abs(c) < tiny) c = tiny
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < tiny) d = tiny
    c = 1 + aa / c
    if (Math.abs(c) < tiny) c = tiny
    d = 1 / d
    const delta = d * c
    h *= delta
    if (Math.abs(delta - 1) < 1e-12) break
  }
  return h
}

/** 正则化不完全 Beta I_x(a, b)。 */
export function incompleteBeta(x, a, b) {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const front = Math.exp(Math.log(x) * a + Math.log(1 - x) * b - (lgamma(a) + lgamma(b) - lgamma(a + b)))
  if (x < (a + 1) / (a + b + 2)) return (front * betaContinuedFraction(a, b, x)) / a
  return 1 - (front * betaContinuedFraction(b, a, 1 - x)) / b
}

/** 正则化上侧不完全 Gamma Q(s, x) = 1 − P(s, x)。 */
export function incompleteGamma(s, x) {
  if (x <= 0) return 1
  if (x < s + 1) {
    // 级数展开 P(s, x)，再取 1 − P。
    let sum = 1 / s
    let term = sum
    for (let n = 1; n < 1000; n += 1) {
      term *= x / (s + n)
      sum += term
      if (Math.abs(term) < Math.abs(sum) * 1e-15) break
    }
    return 1 - sum * Math.exp(-x + s * Math.log(x) - lgamma(s))
  }
  // 连分式直接算 Q(s, x)。
  const tiny = 1e-300
  let b = x + 1 - s
  let c = 1 / tiny
  let d = 1 / b
  let h = d
  for (let i = 1; i < 1000; i += 1) {
    const an = -i * (i - s)
    b += 2
    d = an * d + b
    if (Math.abs(d) < tiny) d = tiny
    c = b + an / c
    if (Math.abs(c) < tiny) c = tiny
    d = 1 / d
    const delta = d * c
    h *= delta
    if (Math.abs(delta - 1) < 1e-15) break
  }
  return h * Math.exp(-x + s * Math.log(x) - lgamma(s))
}

const ERFC_COEFFICIENTS = [
  -1.3026537197817094, 6.4196979235649026e-1, 1.9476473204185836e-2,
  -9.561514786808631e-3, -9.46595344482036e-4, 3.66839497852761e-4,
  4.2523324806907e-5, -2.0278578112534e-5, -1.624290004647e-6,
  1.303655835580e-6, 1.5626441722e-8, -8.5238095915e-8,
  6.529054439e-9, 5.059343495e-9, -9.91364156e-10,
  -2.27365122e-10, 9.6467911e-11, 2.394038e-12,
  -6.886027e-12, 8.94487e-13, 3.13092e-13,
  -1.12708e-13, 3.81e-16, 7.106e-15,
]

/** 互补误差函数 erfc(x)，Chebyshev 逼近，与 distributions.js 用的是同一支。 */
export function erfc(x) {
  const z = Math.abs(x)
  const t = 2 / (2 + z)
  const ty = 4 * t - 2
  let d = 0
  let dd = 0
  for (let index = ERFC_COEFFICIENTS.length - 1; index > 0; index -= 1) {
    const tmp = d
    d = ty * d - dd + ERFC_COEFFICIENTS[index]
    dd = tmp
  }
  const answer = t * Math.exp(-z * z + 0.5 * (ERFC_COEFFICIENTS[0] + ty * d) - dd)
  return x >= 0 ? answer : 2 - answer
}

/** 标准正态的累积分布。 */
export function normalCdf(z) {
  return 0.5 * erfc(-z / Math.SQRT2)
}

/** 标准正态的分位数（Acklam 的逆误差函数近似，相对误差 < 1.2e-9）。 */
export function normalQuantile(p) {
  if (!(p > 0 && p < 1)) return null
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
    1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00]
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
    6.680131188771972e+01, -1.328068155288572e+01]
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
    -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00]
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00,
    3.754408661907416e+00]
  const low = 0.02425
  let x
  if (p < low) {
    const q = Math.sqrt(-2 * Math.log(p))
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  } else if (p <= 1 - low) {
    const q = p - 0.5
    const r = q * q
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q
      / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p))
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  const error = normalCdf(x) - p
  const u = error * Math.sqrt(2 * Math.PI) * Math.exp(0.5 * x * x)
  return x - u / (1 + 0.5 * x * u)
}

/** 双侧 t 检验的 p 值（正则化不完全 Beta）。 */
export function studentP(t, df) {
  if (!Number.isFinite(t) || !Number.isFinite(df) || df <= 0) return null
  return Math.min(1, Math.max(0, incompleteBeta(df / (df + t * t), df / 2, 0.5)))
}

/**
 * 双侧 t 临界值：反解 studentP，分数自由度（Welch）走同一公式。
 * df < 1 有意拒绝（t 分布按自由度至少为 1 处理）；alpha 不在 (0, 1) 也返回 null。
 */
export function tCritical(df, alpha = 0.05) {
  const n = Number(df)
  if (!Number.isFinite(n) || n < 1 || !(alpha > 0 && alpha < 1)) return null
  let low = 0
  let high = 1
  for (let step = 0; step < 64 && studentP(high, n) > alpha; step += 1) {
    low = high
    high *= 2
    if (!Number.isFinite(high)) return null
  }
  const tail = studentP(high, n)
  if (!Number.isFinite(tail) || tail > alpha) return null
  for (let step = 0; step < 200; step += 1) {
    const mid = (low + high) / 2
    if (mid <= low || mid >= high) break
    const p = studentP(mid, n)
    if (!Number.isFinite(p)) return null
    if (p > alpha) low = mid
    else high = mid
  }
  return (low + high) / 2
}

/** Welch t 检验（方差不齐）。 */
export function welch(left, right) {
  const a = left.filter(Number.isFinite)
  const b = right.filter(Number.isFinite)
  if (a.length < 2 || b.length < 2) return null
  const mean = (list) => list.reduce((sum, value) => sum + value, 0) / list.length
  const variance = (list) => {
    const m = mean(list)
    return list.reduce((sum, value) => sum + (value - m) ** 2, 0) / (list.length - 1)
  }
  const meanA = mean(a)
  const meanB = mean(b)
  const va = variance(a) / a.length
  const vb = variance(b) / b.length
  const se = Math.sqrt(va + vb)
  // 三份 0.1 的标准差约 5e-17，se 到不了 0，所以按相对均值判「无方差」。
  const spread = Math.max(1, Math.abs(meanA), Math.abs(meanB))
  if (se <= 1e-12 * spread) {
    return Math.abs(meanA - meanB) <= 1e-9 * spread
      ? { t: 0, df: a.length + b.length - 2, p: 1 }
      : null
  }
  const t = (meanA - meanB) / se
  const df = (va + vb) ** 2 / ((va ** 2) / (a.length - 1) + (vb ** 2) / (b.length - 1))
  return { t, df, p: studentP(t, df) }
}
