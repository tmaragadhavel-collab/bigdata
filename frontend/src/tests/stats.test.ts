import { describe, expect, it } from 'vitest';

import {
  clamp01,
  linearFit,
  logMinMax,
  mean,
  median,
  minMax,
  pearson,
  percentile,
  percentileRankSorted,
  pointBiserial,
  rocAuc,
  seededJitter,
  seededRandom,
} from '@/utils/stats';

describe('percentile', () => {
  it('interpolates linearly between neighbours', () => {
    const values = [1, 2, 3, 4];
    expect(percentile(values, 0)).toBe(1);
    expect(percentile(values, 1)).toBe(4);
    expect(percentile(values, 0.5)).toBe(2.5);
  });

  it('does not require sorted input', () => {
    expect(percentile([4, 1, 3, 2], 0.5)).toBe(2.5);
  });

  it('returns 0 for an empty array rather than NaN', () => {
    expect(percentile([], 0.9)).toBe(0);
    expect(median([])).toBe(0);
    expect(mean([])).toBe(0);
  });

  it('clamps p outside [0, 1]', () => {
    expect(percentile([1, 2, 3], -1)).toBe(1);
    expect(percentile([1, 2, 3], 2)).toBe(3);
  });
});

describe('percentileRankSorted', () => {
  const sorted = [1, 2, 2, 3, 10];

  it('reports the share of the fleet at or below the value', () => {
    expect(percentileRankSorted(sorted, 0)).toBe(0);
    expect(percentileRankSorted(sorted, 1)).toBe(20);
    expect(percentileRankSorted(sorted, 2)).toBe(60);
    expect(percentileRankSorted(sorted, 10)).toBe(100);
  });

  it('handles values between observations', () => {
    expect(percentileRankSorted(sorted, 2.5)).toBe(60);
  });

  it('returns 0 for an empty distribution', () => {
    expect(percentileRankSorted([], 5)).toBe(0);
  });
});

describe('normalisation helpers', () => {
  it('clamps minMax output into [0, 1]', () => {
    expect(minMax(5, 0, 10)).toBe(0.5);
    expect(minMax(-5, 0, 10)).toBe(0);
    expect(minMax(50, 0, 10)).toBe(1);
  });

  it('returns 0 for a constant column instead of dividing by zero', () => {
    expect(minMax(4, 4, 4)).toBe(0);
    expect(minMax(4, 10, 2)).toBe(0);
  });

  it('returns 1 for a value above a collapsed cap, preserving monotonicity', () => {
    // Happens when p99 lands on the minimum: almost all one value, a few
    // outliers. The outlier is the top of the range, not the bottom.
    expect(minMax(54_000, 100, 100)).toBe(1);
    expect(logMinMax(54_000, 100, 100)).toBe(1);
  });

  it('log-scales with log1p so 0 maps to the floor', () => {
    expect(logMinMax(0, 0, 1000)).toBe(0);
    expect(logMinMax(1000, 0, 1000)).toBe(1);
    // Log scaling lifts the middle well above the linear 0.1.
    expect(logMinMax(100, 0, 1000)).toBeGreaterThan(0.6);
  });

  it('treats negative input as 0 rather than producing NaN', () => {
    expect(logMinMax(-10, 0, 100)).toBe(0);
  });

  it('clamps NaN to 0', () => {
    expect(clamp01(Number.NaN)).toBe(0);
    expect(minMax(Number.NaN, 0, 10)).toBe(0);
  });
});

describe('pearson', () => {
  it('is +1 for a perfect positive relationship', () => {
    expect(pearson([1, 2, 3, 4], [2, 4, 6, 8])).toBeCloseTo(1, 10);
  });

  it('is -1 for a perfect negative relationship', () => {
    expect(pearson([1, 2, 3, 4], [8, 6, 4, 2])).toBeCloseTo(-1, 10);
  });

  it('is 0 when either series is constant', () => {
    expect(pearson([1, 1, 1, 1], [1, 2, 3, 4])).toBe(0);
  });

  it('needs at least two points', () => {
    expect(pearson([1], [1])).toBe(0);
    expect(pearson([], [])).toBe(0);
  });

  it('matches point-biserial for a binary series', () => {
    const values = [1, 2, 3, 4, 5, 6];
    const binary = [0, 0, 0, 1, 1, 1];
    expect(pointBiserial(values, binary)).toBeCloseTo(pearson(values, binary), 12);
  });
});

describe('linearFit', () => {
  it('recovers a known slope and intercept', () => {
    const fit = linearFit([0, 1, 2, 3], [1, 3, 5, 7]);
    expect(fit?.slope).toBeCloseTo(2, 10);
    expect(fit?.intercept).toBeCloseTo(1, 10);
  });

  it('returns null for constant x, where no line is defined', () => {
    expect(linearFit([2, 2, 2], [1, 2, 3])).toBeNull();
  });
});

describe('rocAuc', () => {
  it('is 1 for a perfectly separating score', () => {
    expect(rocAuc([1, 2, 3, 4], [0, 0, 1, 1])).toBe(1);
  });

  it('is 0 for a perfectly inverted score', () => {
    expect(rocAuc([4, 3, 2, 1], [0, 0, 1, 1])).toBe(0);
  });

  it('is 0.5 for a constant score (all ties)', () => {
    expect(rocAuc([1, 1, 1, 1], [0, 0, 1, 1])).toBe(0.5);
  });

  it('uses mid-ranks for partial ties', () => {
    // One positive tied with one negative at the top: 0.5 credit for that pair.
    expect(rocAuc([1, 2, 2], [0, 0, 1])).toBeCloseTo(0.75, 10);
  });

  it('returns 0.5 when a class is absent, rather than NaN', () => {
    expect(rocAuc([1, 2, 3], [0, 0, 0])).toBe(0.5);
    expect(rocAuc([1, 2, 3], [1, 1, 1])).toBe(0.5);
    expect(rocAuc([], [])).toBe(0.5);
  });

  it('is unaffected by the input order', () => {
    const a = rocAuc([1, 2, 3, 4, 5], [0, 1, 0, 1, 1]);
    const b = rocAuc([5, 4, 3, 2, 1], [1, 1, 0, 1, 0]);
    expect(a).toBeCloseTo(b, 12);
  });
});

describe('seeded randomness', () => {
  it('is deterministic for a given seed', () => {
    expect(seededRandom('TR-00001')).toBe(seededRandom('TR-00001'));
  });

  it('differs between seeds', () => {
    expect(seededRandom('TR-00001')).not.toBe(seededRandom('TR-00002'));
  });

  it('stays inside [0, 1)', () => {
    for (let i = 0; i < 500; i += 1) {
      const value = seededRandom(`TR-${i}`);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('keeps jitter inside the requested amplitude', () => {
    for (let i = 0; i < 500; i += 1) {
      expect(Math.abs(seededJitter(`TR-${i}`, 0.1))).toBeLessThanOrEqual(0.1);
    }
  });
});
