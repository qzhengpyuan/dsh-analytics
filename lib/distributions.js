// 概率分布计算器（相当于 SPSS 的 CDF.* / IDF.* / PDF.* 函数，给一个对话框用）。
//
// 尾概率一律复用 lib/tables.js 那几个已经在用的实现（卡方、t、F 的 p 值），
// 这样计算器和 ANOVA / t 检验输出的 P 不可能对不上；正态与 Gamma 走 lib/dist.js。
import { chiSquareP, studentP, fP } from './tables.js';
import { lgamma, normalCdf, normalQuantile } from './dist.js';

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

function invert(cumulative, probability, high = 1, tolerance = 1e-12) {
  if (!(probability > 0 && probability < 1)) return null;
  let top = high;
  for (let step = 0; step < 200 && (cumulative(top) ?? 1) < probability; step += 1) {
    top *= 2;
    if (!Number.isFinite(top)) return null;
  }
  let low = 0;
  for (let step = 0; step < 400; step += 1) {
    const middle = (low + top) / 2;
    if ((cumulative(middle) ?? 1) < probability - tolerance) low = middle;
    else top = middle;
    if (top - low <= Math.abs(top) * 1e-15) break;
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
  let support = '（−∞, +∞）';
  const extra = [];

  if (name === 'normal') {
    pdf = normalPdf(x);
    cdf = normalCdf(x);
    if (probability !== null) quantile = normalQuantile(probability);
  } else if (name === 't') {
    need(df1, '自由度 df');
    const twoSided = studentP(x, df1);
    if (twoSided === null) throw new Error('自由度必须是正数');
    cdf = x >= 0 ? 1 - twoSided / 2 : twoSided / 2;
    pdf = Math.exp(lgamma((df1 + 1) / 2) - lgamma(df1 / 2)) / Math.sqrt(df1 * Math.PI)
      * (1 + (x * x) / df1) ** (-(df1 + 1) / 2);
    if (probability !== null) quantile = invert((point) => (point >= 0 ? 1 - (studentP(point, df1) ?? 1) / 2 : (studentP(point, df1) ?? 2) / 2), probability);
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
    cdf = x <= 0 ? 0 : 1 - (fP(x, df1, df2) ?? 0);
    if (x <= 0) pdf = 0; else {
      pdf = Math.exp((df1 / 2) * Math.log(df1 / df2) + (df1 / 2 - 1) * Math.log(x)
        - ((df1 + df2) / 2) * Math.log(1 + (df1 * x) / df2)
        - lgamma(df1 / 2) - lgamma(df2 / 2) + lgamma((df1 + df2) / 2));
    }
    if (probability !== null) quantile = invert((point) => 1 - (fP(point, df1, df2) ?? 0), probability);
    support = '（0, +∞）';
  } else if (name === 'binomial') {
    if (!Number.isInteger(size) || size <= 0) throw new Error('二项分布要给定试验次数 n（正整数）');
    if (!(success >= 0 && success <= 1)) throw new Error('二项分布要给定成功概率 p（0 到 1 之间）');
    const k = Math.round(x);
    if (k < 0 || k > size) { cdf = k < 0 ? 0 : 1; pdf = 0; } else {
      pdf = Math.exp(lgamma(size + 1) - lgamma(k + 1) - lgamma(size - k + 1)
        + k * Math.log(success || Number.MIN_VALUE) + (size - k) * Math.log(1 - success || Number.MIN_VALUE));
      let total = 0;
      for (let index = 0; index <= k; index += 1) {
        total += Math.exp(lgamma(size + 1) - lgamma(index + 1) - lgamma(size - index + 1)
          + index * Math.log(success || Number.MIN_VALUE) + (size - index) * Math.log(1 - success || Number.MIN_VALUE));
      }
      cdf = Math.min(1, total);
    }
    if (probability !== null) {
      quantile = invert((point) => {
        const limit = Math.floor(point);
        let total = 0;
        for (let index = 0; index <= Math.min(limit, size); index += 1) {
          total += Math.exp(lgamma(size + 1) - lgamma(index + 1) - lgamma(size - index + 1)
            + index * Math.log(success || Number.MIN_VALUE) + (size - index) * Math.log(1 - success || Number.MIN_VALUE));
        }
        return Math.min(1, total);
      }, probability, size, inputTolerance(probability));
      // 二分只会逼到 4.999999999999998 这种邻近值，取整到最近的计数，不能 floor。
      quantile = Math.round(quantile);
    }
    support = `0 … ${size}`;
    extra.push(`期望 np = ${(size * success).toFixed(4)}，方差 np(1−p) = ${(size * success * (1 - success)).toFixed(4)}`);
  } else {
    need(lambda, '均值 λ');
    const k = Math.round(x);
    if (k < 0) { cdf = 0; pdf = 0; } else {
      pdf = Math.exp(-lambda + k * Math.log(lambda) - lgamma(k + 1));
      let total = 0;
      for (let index = 0; index <= k; index += 1) total += Math.exp(-lambda + index * Math.log(lambda) - lgamma(index + 1));
      cdf = Math.min(1, total);
    }
    if (probability !== null) {
      quantile = invert((point) => {
        const limit = Math.floor(point);
        let total = 0;
        for (let index = 0; index <= limit; index += 1) total += Math.exp(-lambda + index * Math.log(lambda) - lgamma(index + 1));
        return Math.min(1, total);
      }, probability, Math.max(10, lambda * 2), inputTolerance(probability));
      quantile = Math.round(quantile);
    }
    support = '0 … ∞';
    extra.push(`期望 = 方差 = λ = ${lambda}`);
  }

  const discrete = name === 'binomial' || name === 'poisson';
  return {
    distribution: name,
    label,
    x,
    support,
    discrete,
    pdf,
    cdf,
    lowerTail: cdf,
    upperTail: 1 - cdf,
    twoSided: Math.min(1, 2 * Math.min(cdf, 1 - cdf)),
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
      `单侧上尾 P(X ≥ x) = ${(1 - cdf).toFixed(6)}；双侧 = ${Math.min(1, 2 * Math.min(cdf, 1 - cdf)).toFixed(6)}。`,
      probability !== null && quantile !== null
        ? `累积概率 ${probability} 对应的分位数 = ${quantile.toFixed(6)}。`
        : '想算分位数就填一个累积概率（比如 0.975）。',
      discrete ? '离散分布的上尾按累积函数算：P(X ≥ x) = 1 − P(X ≤ x − 1)，两者差一个点概率。' : null,
      ...extra,
    ].filter(Boolean),
  };
}

export { normalCdf, normalQuantile, factorial };
