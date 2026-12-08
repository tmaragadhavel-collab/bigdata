/**
 * utils/stats.ts
 *
 * Pure statistics helpers. No React, no DOM, no provider imports - so they are
 * unit-testable and map 1:1 onto PySpark equivalents later.
 *
 * TODO(HADOOP): each function here has a direct Spark counterpart
 * (mean -> F.avg, percentile -> F.percentile_approx, pearson -> F.corr,
 * auc -> BinaryClassificationEvaluator). The formulas are kept simple and
 * explicit so the port is mechanical.
 */

export function sum(values: readonly number[]): number {
  let total = 0;
  for (const v of values) total += v;
  return total;
}

export function mean(values: readonly number[]): number {
  return values.length === 0 ? 0 : sum(values) / values.length;
}

/** Population standard deviation. */
export function stdDev(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const mu = mean(values);
  let acc = 0;
  for (const v of values) acc += (v - mu) * (v - mu);
  return Math.sqrt(acc / values.length);
}

/**
 * Linear-interpolated percentile (the "R-7" / Excel PERCENTILE.INC method).
 * `p` is a fraction in [0, 1]. Returns 0 for an empty input.
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const clamped = Math.min(1, Math.max(0, p));
  const pos = clamped * (sorted.length - 1);
  const lowIndex = Math.floor(pos);
  const highIndex = Math.ceil(pos);
  const low = sorted[lowIndex] ?? 0;
  const high = sorted[highIndex] ?? low;
  if (lowIndex === highIndex) return low;
  return low + (high - low) * (pos - lowIndex);
}

/** Percentile of an already-sorted ascending array - avoids re-sorting in loops. */
export function percentileSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const clamped = Math.min(1, Math.max(0, p));
  const pos = clamped * (sorted.length - 1);
  const lowIndex = Math.floor(pos);
  const highIndex = Math.ceil(pos);
  const low = sorted[lowIndex] ?? 0;
  const high = sorted[highIndex] ?? low;
  if (lowIndex === highIndex) return low;
  return low + (high - low) * (pos - lowIndex);
}

export function median(values: readonly number[]): number {
  return percentile(values, 0.5);
}

export function minOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let m = Number.POSITIVE_INFINITY;
  for (const v of values) if (v < m) m = v;
  return m;
}

export function maxOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let m = Number.NEGATIVE_INFINITY;
  for (const v of values) if (v > m) m = v;
  return m;
}

export function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

/**
 * Min-max normalisation to [0, 1].
 *
 * Degenerate range (max <= min) happens in two different situations and they
 * need different answers:
 *   - a genuinely constant column (every value equals min): return 0, because a
 *     constant feature must not contribute. This is the `airNetwork` case, which
 *     is also excluded by weight.
 *   - a column that is almost all one value plus a few large outliers, where the
 *     p99 cap collapses onto the minimum: a value ABOVE the collapsed cap is at
 *     the top of the range, so return 1. Returning 0 here would score the single
 *     most extreme row in the fleet as the least severe, and would break
 *     monotonicity.
 */
export function minMax(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  // Inverted bounds are malformed input, not a collapsed cap - contribute nothing.
  if (max < min) return 0;
  if (max === min) return value > max ? 1 : 0;
  return clamp01((value - min) / (max - min));
}

/** log1p then min-max, for the heavy right-skewed fields (EENS, users, power). */
export function logMinMax(value: number, min: number, max: number): number {
  const safe = Math.max(0, Number.isFinite(value) ? value : 0);
  return minMax(Math.log1p(safe), Math.log1p(Math.max(0, min)), Math.log1p(Math.max(0, max)));
}

/**
 * Share of the fleet at or below `value`, as 0-100. Expects a sorted array;
 * uses binary search so the detail page can rank 13 fields over 15,873 rows
 * without a visible pause.
 */
export function percentileRankSorted(sorted: readonly number[], value: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sorted[mid] ?? 0) <= value) lo = mid + 1;
    else hi = mid;
  }
  return (lo / n) * 100;
}

/** Pearson correlation coefficient. Returns 0 when either series is constant. */
export function pearson(xs: readonly number[], ys: readonly number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i += 1) {
    sx += xs[i] ?? 0;
    sy += ys[i] ?? 0;
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i += 1) {
    const a = (xs[i] ?? 0) - mx;
    const b = (ys[i] ?? 0) - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const den = Math.sqrt(dx * dy);
  return den === 0 ? 0 : num / den;
}

/**
 * Point-biserial correlation between a continuous series and a 0/1 series.
 * Mathematically identical to Pearson when one side is binary, kept as a named
 * function because that is how it is reported in the UI.
 */
export function pointBiserial(
  values: readonly number[],
  binary: readonly number[],
): number {
  return pearson(values, binary);
}

/** Ordinary least squares fit of y on x. Null when x is constant. */
export function linearFit(
  xs: readonly number[],
  ys: readonly number[],
): { slope: number; intercept: number } | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i += 1) {
    sx += xs[i] ?? 0;
    sy += ys[i] ?? 0;
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i += 1) {
    const a = (xs[i] ?? 0) - mx;
    num += a * ((ys[i] ?? 0) - my);
    den += a * a;
  }
  if (den === 0) return null;
  const slope = num / den;
  return { slope, intercept: my - slope * mx };
}

/**
 * ROC AUC via the rank-sum (Mann-Whitney U) identity, with mid-ranks for ties.
 * Returns 0.5 when either class is empty, i.e. "no information".
 *
 * This is an INFORMAL, IN-SAMPLE check: the score was not fitted to `burned`,
 * but it was also never validated against it. The UI must say so.
 */
export function rocAuc(scores: readonly number[], labels: readonly number[]): number {
  const n = Math.min(scores.length, labels.length);
  if (n === 0) return 0.5;

  const indices = Array.from({ length: n }, (_, i) => i);
  indices.sort((a, b) => (scores[a] ?? 0) - (scores[b] ?? 0));

  // Mid-ranks: tied scores all receive the average of the ranks they span.
  const ranks = new Array<number>(n).fill(0);
  let i = 0;
  while (i < n) {
    let j = i;
    const value = scores[indices[i] ?? 0] ?? 0;
    while (j + 1 < n && (scores[indices[j + 1] ?? 0] ?? 0) === value) j += 1;
    const avgRank = (i + j + 2) / 2; // ranks are 1-based
    for (let k = i; k <= j; k += 1) ranks[indices[k] ?? 0] = avgRank;
    i = j + 1;
  }

  let positives = 0;
  let rankSumPositive = 0;
  for (let k = 0; k < n; k += 1) {
    if ((labels[k] ?? 0) === 1) {
      positives += 1;
      rankSumPositive += ranks[k] ?? 0;
    }
  }
  const negatives = n - positives;
  if (positives === 0 || negatives === 0) return 0.5;

  return (rankSumPositive - (positives * (positives + 1)) / 2) / (positives * negatives);
}

/**
 * Deterministic pseudo-random number in [0, 1) from a string seed
 * (FNV-1a hash -> mulberry32). Used for jitter and the stratified scatter
 * sample so every render and every reviewer sees identical output.
 */
export function seededRandom(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  let t = (hash + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), 1 | t) >>> 0;
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Symmetric deterministic jitter in [-amount, +amount]. */
export function seededJitter(seed: string, amount: number): number {
  return (seededRandom(seed) * 2 - 1) * amount;
}

export function pct(part: number, whole: number): number {
  return whole === 0 ? 0 : (part / whole) * 100;
}

export function round(value: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}
