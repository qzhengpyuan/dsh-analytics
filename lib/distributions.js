// 概率分布计算器（相当于 SPSS 的 CDF.* / IDF.* / PDF.* 函数，给一个对话框用）。
//
// 尾概率一律复用 lib/tables.js 那几个已经在用的实现（卡方、t、F 的 p 值），
// 这样计算器和 ANOVA / t 检验输出的 P 不可能对不上；正态与 Gamma 走 lib/dist.js。
import { chiSquareP, studentP } from './tables.js';
import { incompleteBeta, lgamma, normalCdf, normalQuantile } from './dist.js';

const SQRT2PI = Math.sqrt(2 * Math.PI);

function normalPdf(z) {
  return Math.exp(-0.5 * z * z) / SQRT2PI;
}

function factorial(n) {
  if (n <= 1) return 1;
  let product = 1;
  for (let index = 2; index <= n; index += 1) product *= index;
  return product;
}

// 二分反查：累积函数单调，先翻倍找上界再对半分到双精度。
/**
 * The tightening trick the discrete quantiles need: the tolerance is half a unit
 * in the last decimal the caller actually typed. Someone who reads CDF(5) off the
 * panel as 0.623047 and asks for that quantile means 5, not 6 — the true value is
 * 0.6230468750005, which is 1.2e-7 below what they typed. Someone who types
 * 0.8571234620 means exactly that, and 1.6e-9 of slack must not swallow the step
 * to the next count. Deriving the slack from the input's own precision satisfies
 * both; a flat 1e-6 cannot.
 */
function inputTolerance(probability) {
  const decimals = (String(probability).split('.')[1] ?? '').length;
  if (!decimals) return 1e-6;
  return Math.min(1e-6, 0.5 * 10 ** -decimals);
}

const NORMAL_TAIL_DF = 1e8;

/** Two-sided t tail, avoiding cancellation in df/(df+t²) for large df. */
function twoSidedTTail(t, df) {
  if (!Number.isFinite(t) || !Number.isFinite(df) || df <= 0) return null;
  if (df > NORMAL_TAIL_DF) return 2 * normalCdf(-Math.abs(t));
  if (t === 0) return 1;
  const square = t * t;
  if (square <= df) {
    const x = square / (df + square);
    if (!(x > 0)) return 1;
    const inner = incompleteBeta(x, 0.5, df / 2);
    return Math.max(0, Math.min(1, 1 - inner));
  }
  return studentP(t, df);
}

function invert(cumulative, probability, high = 1, tolerance = 0, allowNegative = false) {
  if (!(probability > 0 && probability < 1)) return null;
  let low = 0;
  let top = high;
  if (allowNegative && (cumulative(0) ?? 1) >= probability) {
    // 定义域含负半轴（t 分布）：从 0 向下翻倍找下界。
    top = 0;
    low = -1;
    for (let step = 0; step < 200 && (cumulative(low) ?? 0) > probability; step += 1) {
      low *= 2;
      if (!Number.isFinite(low)) return null;
    }
    if ((cumulative(low) ?? 0) > probability) return null;
  } else {
    for (let step = 0; step < 200 && (cumulative(top) ?? 1) < probability; step += 1) {
      top *= 2;
      if (!Number.isFinite(top)) return null;
    }
  }
  for (let step = 0; step < 400; step += 1) {
    const middle = (low + top) / 2;
    if (middle === low || middle === top) break;
    if ((cumulative(middle) ?? 1) < probability - tolerance) low = middle;
    else top = middle;
    if (top - low <= Math.max(Math.abs(top), Math.abs(low)) * 1e-15) break;
  }
  return (low + top) / 2;
}

function distributionOf(name) {
  switch (String(name ?? '').toLowerCase()) {
    case 'normal':
    case 'z':
      return 'normal';
    case 't':
    case 'student':
      return 't';
    case 'chi':
    case 'chi2':
    case 'chisquare':
      return 'chiSquare';
    case 'f':
      return 'f';
    case 'binomial':
    case 'binom':
      return 'binomial';
    case 'poisson':
      return 'poisson';
    default:
      return null;
  }
}

/**
 * Evaluates one distribution at one point.
 *
 * `x` is the statistic (for the discrete distributions: a count), `df1`/`df2`
 * are the degrees of freedom, `n`/`p` are the binomial size and probability,
 * `lambda` is the Poisson mean. The result carries the density or mass, the
 * cumulative probability at the point, both tails and (when `probability` is
 * given) the quantile, so a caller never has to combine pieces itself.
 * Discrete distributions keep the strict real-line definition: non-integer x
 * has zero mass, CDF is P(X <= floor(x)) and the upper tail P(X >= x) is
 * 1 - P(X <= ceil(x) - 1), so it agrees with the table label on integer points.
 */
export function computeDistribution(options = {}) {
  const name = distributionOf(options.distribution);
  if (!name) throw new Error('不认识的分布：可用 normal / t / chiSquare / f / binomial / poisson');
  const label = { normal: '正态', t: 't', chiSquare: '卡方', f: 'F', binomial: '二项', poisson: '泊松' }[name];
  const x = Number(options.x);
  if (!Number.isFinite(x)) throw new Error('要给定点 x（要算的那个统计量或计数）');
  const probability = options.probability === undefined || options.probability === null || options.probability === ''
    ? null
    : Number(options.probability);
  if (probability !== null && !(probability > 0 && probability < 1)) {
    throw new Error('累积概率要在 0 与 1 之间（不含端点）：分位数只在中间那段有定义');
  }

  const df1 = Number(options.df1);
  const df2 = Number(options.df2);
  const size = Number(options.n);
  const success = Number(options.p);
  const lambda = Number(options.lambda);

  const need = (value, description) => {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${label}分布要给定${description}`);
  };

  let pdf;
  let cdf;
  let quantile = null;
  let upperTail;
  let twoSided;
  let support = '（−∞, +∞）';
  const extra = [];

  if (name === 'normal') {
    pdf = normalPdf(x);
    cdf = normalCdf(x);
    if (probability !== null) quantile = normalQuantile(probability);
  } else if (name === 't') {
    need(df1, '自由度 df');
    const tail = twoSidedTTail(x, df1);
    if (tail === null) throw new Error('自由度必须是正数');
    cdf = x >= 0 ? 1 - tail / 2 : tail / 2;
    pdf = df1 > NORMAL_TAIL_DF
      ? normalPdf(x)
      : Math.exp(lgamma((df1 + 1) / 2) - lgamma(df1 / 2)) / Math.sqrt(df1 * Math.PI)
        * (1 + (x * x) / df1) ** (-(df1 + 1) / 2);
    if (probability !== null) {
      const cdfAt = (point) => {
        const value = twoSidedTTail(point, df1);
        if (value === null) return point >= 0 ? 1 : 0;
        return point >= 0 ? 1 - value / 2 : value / 2;
      };
      quantile = probability === 0.5 ? 0 : invert(cdfAt, probability, 1, 0, true);
    }
    if (df1 > NORMAL_TAIL_DF) extra.push('自由度大于 1e8 时 t 分布按标准正态近似计算');
    // 对称分布：上尾与下尾互换着看。
    support = '（−∞, +∞）';
  } else if (name === 'chiSquare') {
    need(df1, '自由度 df');
    cdf = 1 - (chiSquareP(x, df1) ?? 0);
    if (x <= 0) { cdf = 0; pdf = 0; } else {
      pdf = Math.exp((df1 / 2 - 1) * Math.log(x) - x / 2 - lgamma(df1 / 2) - (df1 / 2) * Math.log(2));
    }
    if (probability !== null) quantile = invert((point) => 1 - (chiSquareP(point, df1) ?? 0), probability);
    support = '（0, +∞）';
  } else if (name === 'f') {
    need(df1, '分子自由度 df1');
    need(df2, '分母自由度 df2');
    const fCdf = (value) => (value <= 0 ? 0 : incompleteBeta((df1 * value) / (df2 + df1 * value), df1 / 2, df2 / 2));
    cdf = fCdf(x);
    if (x <= 0) pdf = 0; else {
      pdf = Math.exp((df1 / 2) * Math.log(df1 / df2) + (df1 / 2 - 1) * Math.log(x)
        - ((df1 + df2) / 2) * Math.log(1 + (df1 * x) / df2)
        - lgamma(df1 / 2) - lgamma(df2 / 2) + lgamma((df1 + df2) / 2));
    }
    if (probability !== null) quantile = invert(fCdf, probability);
    support = '（0, +∞）';
  } else if (name === 'binomial') {
    if (!Number.isInteger(size) || size <= 0) throw new Error('二项分布要给定试验次数 n（正整数）');
    if (!(success >= 0 && success <= 1)) throw new Error('二项分布要给定成功概率 p（0 到 1 之间）');
    const mass = (k) => {
      if (k < 0 || k > size) return 0;
      if (success === 0) return k === 0 ? 1 : 0;
      if (success === 1) return k === size ? 1 : 0;
      return Math.exp(lgamma(size + 1) - lgamma(k + 1) - lgamma(size - k + 1)
        + k * Math.log(success || Number.MIN_VALUE) + (size - k) * Math.log(1 - success || Number.MIN_VALUE));
    };
    const cumulative = (limit) => {
      if (limit < 0) return 0;
      if (limit >= size) return 1;
      if (success === 0) return 1;
      if (success === 1) return 0;
      let total = 0;
      for (let index = 0; index <= limit; index += 1) total += mass(index);
      return Math.min(1, total);
    };
    pdf = Number.isInteger(x) ? mass(x) : 0;
    cdf = cumulative(Math.floor(x));
    upperTail = 1 - cumulative(Math.ceil(x) - 1);
    twoSided = Math.min(1, 2 * Math.min(cdf, upperTail));
    if (probability !== null) {
      quantile = invert((point) => cumulative(Math.floor(point)), probability, size, inputTolerance(probability));
      // 二分只会逼到 4.999999999999998 这种邻近值，取整到最近的计数，不能 floor。
      quantile = Math.round(quantile);
    }
    support = `0 … ${size}`;
    extra.push(`期望 np = ${(size * success).toFixed(4)}，方差 np(1−p) = ${(size * success * (1 - success)).toFixed(4)}`);
  } else {
    need(lambda, '均值 λ');
    const mass = (k) => (k < 0 ? 0 : Math.exp(-lambda + k * Math.log(lambda) - lgamma(k + 1)));
    const cumulative = (limit) => {
      if (limit < 0) return 0;
      let total = 0;
      for (let index = 0; index <= limit; index += 1) total += mass(index);
      return Math.min(1, total);
    };
    pdf = Number.isInteger(x) ? mass(x) : 0;
    cdf = cumulative(Math.floor(x));
    upperTail = 1 - cumulative(Math.ceil(x) - 1);
    twoSided = Math.min(1, 2 * Math.min(cdf, upperTail));
    if (probability !== null) {
      quantile = invert((point) => cumulative(Math.floor(point)), probability, Math.max(10, lambda * 2), inputTolerance(probability));
      quantile = Math.round(quantile);
    }
    support = '0 … ∞';
    extra.push(`期望 = 方差 = λ = ${lambda}`);
  }

  const discrete = name === 'binomial' || name === 'poisson';
  if (!discrete) {
    upperTail = 1 - cdf;
    twoSided = Math.min(1, 2 * Math.min(cdf, upperTail));
  }
  return {
    distribution: name,
    label,
    x,
    support,
    discrete,
    pdf,
    cdf,
    lowerTail: cdf,
    upperTail,
    twoSided,
    probability,
    quantile,
    parameters: {
      df1: Number.isFinite(df1) ? df1 : null,
      df2: Number.isFinite(df2) ? df2 : null,
      n: Number.isFinite(size) ? size : null,
      p: Number.isFinite(success) ? success : null,
      lambda: Number.isFinite(lambda) ? lambda : null,
    },
    notes: [
      `${label}分布在 x = ${x} 处：${discrete ? '概率质量' : '密度'} ${pdf.toFixed(6)}，累积概率 ${cdf.toFixed(6)}。`,
      `单侧上尾 P(X ≥ x) = ${upperTail.toFixed(6)}；双侧 = ${twoSided.toFixed(6)}。`,
      probability !== null && quantile !== null
        ? `累积概率 ${probability} 对应的分位数 = ${quantile.toFixed(6)}。`
        : '想算分位数就填一个累积概率（比如 0.975）。',
      discrete ? '离散分布只在整数点有概率质量：非整数 x 时 P(X = x) = 0、P(X ≤ x) = P(X ≤ floor(x))；上尾 P(X ≥ x) = 1 − P(X ≤ ceil(x) − 1)（整数点上即 1 − P(X ≤ x − 1)）；双侧 = min(1, 2 × min(P(X ≤ x), P(X ≥ x)))。' : null,
      ...extra,
    ].filter(Boolean),
  };
}

export { normalCdf, normalQuantile, factorial };
