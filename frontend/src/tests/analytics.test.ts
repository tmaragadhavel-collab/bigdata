import { describe, expect, it } from 'vitest';

import {
  applyFilters,
  computeAlerts,
  computeFailureStatistics,
  computeFilterOptions,
  computeHistogram,
  computeRiskDistribution,
  computeSegmentStatistics,
  computeSummary,
  matchesFilters,
  sampleScatter,
  sortTransformers,
} from '@/services/analyticsService';
import { POWER_RANGES, SCATTER_POINT_CAP, powerRangeOf } from '@/utils/riskConfig';
import { makeFleetRecords, makeRecord, scoreAll } from './fixtures';

const fleet = scoreAll(makeFleetRecords(400));

describe('power bins', () => {
  it('treats the upper bound as inclusive and the lower bound as exclusive', () => {
    expect(powerRangeOf(10).id).toBe('le10');
    expect(powerRangeOf(10.1).id).toBe('10-25');
    expect(powerRangeOf(25).id).toBe('10-25');
    expect(powerRangeOf(25.1).id).toBe('25-50');
    expect(powerRangeOf(50).id).toBe('25-50');
    expect(powerRangeOf(100).id).toBe('50-100');
    expect(powerRangeOf(250).id).toBe('100-250');
    expect(powerRangeOf(250.01).id).toBe('gt250');
  });

  it('places the real-data extremes in the first and last band', () => {
    expect(powerRangeOf(5).id).toBe('le10');
    expect(powerRangeOf(2000).id).toBe('gt250');
  });

  it('assigns every band exactly one home for the standard ratings', () => {
    const standard = [5, 10, 15, 25, 30, 37.5, 45, 50, 75, 112.5];
    for (const kva of standard) {
      const matching = POWER_RANGES.filter((r) => {
        const aboveMin = r.min === null || kva > r.min;
        const belowMax = r.max === null || kva <= r.max;
        return aboveMin && belowMax;
      });
      expect(matching).toHaveLength(1);
    }
  });
});

describe('filters', () => {
  it('returns every row for an empty filter object', () => {
    expect(applyFilters(fleet, {}).length).toBe(fleet.length);
    expect(applyFilters(fleet, undefined).length).toBe(fleet.length);
  });

  it('treats an empty array as "no constraint", not "match nothing"', () => {
    expect(applyFilters(fleet, { locations: [] }).length).toBe(fleet.length);
    expect(applyFilters(fleet, { clientTypes: [] }).length).toBe(fleet.length);
  });

  it('ANDs across fields and ORs within a field', () => {
    const both = applyFilters(fleet, { locations: [0, 1] });
    expect(both.length).toBe(fleet.length);

    const narrow = applyFilters(fleet, { locations: [1], criticality: [1] });
    expect(narrow.every((t) => t.location === 1 && t.criticality === 1)).toBe(true);

    const locationOnly = applyFilters(fleet, { locations: [1] });
    expect(narrow.length).toBeLessThanOrEqual(locationOnly.length);
  });

  it('distinguishes burned=false from "no burned filter"', () => {
    const burnedOnly = applyFilters(fleet, { burned: true });
    const notBurnedOnly = applyFilters(fleet, { burned: false });
    expect(burnedOnly.every((t) => t.burned === 1)).toBe(true);
    expect(notBurnedOnly.every((t) => t.burned === 0)).toBe(true);
    expect(burnedOnly.length + notBurnedOnly.length).toBe(fleet.length);
  });

  it('applies burning rate bounds inclusively', () => {
    const rows = applyFilters(fleet, { burningRateMin: 0.2, burningRateMax: 0.6 });
    expect(rows.every((t) => t.burningRate >= 0.2 && t.burningRate <= 0.6)).toBe(true);
    expect(rows.some((t) => t.burningRate === 0.2)).toBe(true);
    expect(rows.some((t) => t.burningRate === 0.6)).toBe(true);
  });

  it('filters power by band, matching the band edges', () => {
    const rows = applyFilters(fleet, { powerRanges: ['le10'] });
    expect(rows.every((t) => t.power <= 10)).toBe(true);
    expect(rows.some((t) => t.power === 10)).toBe(true);
  });

  it('searches the ID case-insensitively and ignores surrounding whitespace', () => {
    const target = fleet[7];
    expect(target).toBeDefined();
    if (target === undefined) return;
    expect(matchesFilters(target, { search: target.id.toLowerCase() })).toBe(true);
    expect(matchesFilters(target, { search: `  ${target.id}  ` })).toBe(true);
    expect(matchesFilters(target, { search: 'TR-99999' })).toBe(false);
    // A blank search is not a constraint.
    expect(matchesFilters(target, { search: '   ' })).toBe(true);
  });

  it('filters by risk level using the computed level', () => {
    const levels = applyFilters(fleet, { riskLevels: ['LOW'] });
    expect(levels.every((t) => t.risk.level === 'LOW')).toBe(true);
  });
});

describe('sorting and ranking', () => {
  it('ranks by score desc, then burning rate, then EENS, then ID', () => {
    const rows = scoreAll([
      makeRecord({ id: 'TR-00002', burningRate: 0.4, eens: 500 }),
      makeRecord({ id: 'TR-00001', burningRate: 0.4, eens: 500 }),
    ]);
    const sorted = sortTransformers(rows, 'riskScore', 'desc');
    // Identical on every key except the ID, which breaks the tie ascending.
    expect(sorted.map((t) => t.id)).toEqual(['TR-00001', 'TR-00002']);
  });

  it('produces a descending score order', () => {
    const sorted = sortTransformers(fleet, 'riskScore', 'desc');
    for (let i = 1; i < sorted.length; i += 1) {
      expect(sorted[i - 1]?.risk.score ?? 0).toBeGreaterThanOrEqual(sorted[i]?.risk.score ?? 0);
    }
  });

  it('sorts other columns in both directions without losing rows', () => {
    const asc = sortTransformers(fleet, 'power', 'asc');
    const desc = sortTransformers(fleet, 'power', 'desc');
    expect(asc.length).toBe(fleet.length);
    expect(desc.length).toBe(fleet.length);
    expect(asc[0]?.power ?? 0).toBeLessThanOrEqual(asc[asc.length - 1]?.power ?? 0);
    expect(desc[0]?.power ?? 0).toBeGreaterThanOrEqual(desc[desc.length - 1]?.power ?? 0);
  });

  it('sorts IDs as strings', () => {
    const asc = sortTransformers(fleet, 'id', 'asc');
    expect(asc[0]?.id).toBe('TR-00001');
  });
});

describe('risk distribution consistency', () => {
  it('sums the level buckets back to the total', () => {
    const dist = computeRiskDistribution(fleet);
    const summed = dist.buckets.reduce((acc, b) => acc + b.count, 0);
    expect(summed).toBe(fleet.length);
    expect(dist.total).toBe(fleet.length);
  });

  it('sums the bucket percentages to 100', () => {
    const dist = computeRiskDistribution(fleet);
    const summed = dist.buckets.reduce((acc, b) => acc + b.pct, 0);
    expect(summed).toBeCloseTo(100, 6);
  });

  it('sums burned counts per level back to the fleet burned count', () => {
    const dist = computeRiskDistribution(fleet);
    const burnedTotal = dist.buckets.reduce((acc, b) => acc + b.burnedCount, 0);
    expect(burnedTotal).toBe(fleet.filter((t) => t.burned === 1).length);
  });

  it('reports every level, including the empty ones', () => {
    const dist = computeRiskDistribution(fleet);
    expect(dist.buckets.map((b) => b.level)).toEqual(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
  });

  it('returns zeros rather than NaN for an empty selection', () => {
    const dist = computeRiskDistribution([]);
    expect(dist.total).toBe(0);
    for (const bucket of dist.buckets) {
      expect(bucket.count).toBe(0);
      expect(bucket.pct).toBe(0);
      expect(bucket.burnedRatePct).toBe(0);
    }
  });
});

describe('histogram', () => {
  it('counts every value exactly once', () => {
    const hist = computeHistogram(fleet.map((t) => t.risk.score), 0, 100, 20);
    expect(hist.reduce((acc, b) => acc + b.count, 0)).toBe(fleet.length);
    expect(hist).toHaveLength(20);
  });

  it('puts a value on the top edge in the last bin, not out of range', () => {
    const hist = computeHistogram([100], 0, 100, 20);
    expect(hist[19]?.count).toBe(1);
  });
});

describe('summary statistics', () => {
  it('counts high risk as HIGH + CRITICAL', () => {
    const summary = computeSummary(fleet, fleet);
    const expected = fleet.filter(
      (t) => t.risk.level === 'HIGH' || t.risk.level === 'CRITICAL',
    ).length;
    expect(summary.highRiskCount).toBe(expected);
  });

  it('keeps the fleet baseline unfiltered so "vs fleet" stays meaningful', () => {
    const filtered = applyFilters(fleet, { criticality: [1] });
    const summary = computeSummary(filtered, fleet);
    expect(summary.totalTransformers).toBe(filtered.length);
    expect(summary.fleetTotal).toBe(fleet.length);
    expect(summary.fleet.avgRiskScore).toBeCloseTo(
      computeSummary(fleet, fleet).avgRiskScore,
      10,
    );
  });

  it('reports the share of the fleet with burning rate 0 rather than a trend', () => {
    const summary = computeSummary(fleet, fleet);
    const zeros = fleet.filter((t) => t.burningRate === 0).length;
    expect(summary.zeroBurningRatePct).toBeCloseTo((zeros / fleet.length) * 100, 10);
  });

  it('returns zeros, not NaN, for an empty selection', () => {
    const summary = computeSummary([], fleet);
    expect(summary.totalTransformers).toBe(0);
    expect(summary.avgPower).toBe(0);
    expect(summary.burnedRatePct).toBe(0);
    expect(Number.isNaN(summary.avgRiskScore)).toBe(false);
  });
});

describe('failure statistics', () => {
  it('splits burned and not-burned back to the total', () => {
    const stats = computeFailureStatistics(fleet);
    expect(stats.burnedCount + stats.notBurnedCount).toBe(fleet.length);
  });

  it('keeps each bucket set summing to the total', () => {
    const stats = computeFailureStatistics(fleet);
    for (const buckets of [
      stats.byLocation,
      stats.byBurningRate,
      stats.byCriticality,
      stats.byPowerRange,
      stats.bySelfProtection,
    ]) {
      expect(buckets.reduce((acc, b) => acc + b.count, 0)).toBe(fleet.length);
    }
  });

  it('lists burning rate buckets in ascending value order', () => {
    const stats = computeFailureStatistics(fleet);
    const labels = stats.byBurningRate.map((b) => Number(b.label));
    expect([...labels].sort((a, b) => a - b)).toEqual(labels);
  });

  it('marks groups below 30 rows as low sample', () => {
    const tiny = scoreAll(makeFleetRecords(20));
    const stats = computeFailureStatistics(tiny);
    expect(stats.byLocation.every((b) => b.lowSample)).toBe(true);
  });
});

describe('segment statistics', () => {
  it('sums each grouping back to the total', () => {
    const segments = computeSegmentStatistics(fleet);
    expect(segments.byLocation.reduce((acc, s) => acc + s.count, 0)).toBe(fleet.length);
    expect(segments.byClientType.reduce((acc, s) => acc + s.count, 0)).toBe(fleet.length);
    expect(segments.byInstallationType.reduce((acc, s) => acc + s.count, 0)).toBe(fleet.length);
  });

  it('builds a cross tab whose cells sum to the total', () => {
    const segments = computeSegmentStatistics(fleet);
    expect(segments.crossTab.reduce((acc, c) => acc + c.count, 0)).toBe(fleet.length);
  });

  it('never reports a high-risk count above the segment size', () => {
    for (const s of computeSegmentStatistics(fleet).byClientType) {
      expect(s.highRiskCount).toBeLessThanOrEqual(s.count);
      expect(s.criticalCount).toBeLessThanOrEqual(s.highRiskCount);
    }
  });
});

describe('scatter sampling', () => {
  it('caps the point count and says so', () => {
    const big = scoreAll(makeFleetRecords(5000));
    const scatter = sampleScatter(big, (t) => t.power, (t) => t.risk.score);
    expect(scatter.shown).toBe(SCATTER_POINT_CAP);
    expect(scatter.total).toBe(5000);
    expect(scatter.capped).toBe(true);
  });

  it('keeps every burned point, because they are the 4% the analysis is about', () => {
    const big = scoreAll(makeFleetRecords(5000));
    const burnedTotal = big.filter((t) => t.burned === 1).length;
    const scatter = sampleScatter(big, (t) => t.power, (t) => t.risk.score);
    expect(scatter.points.filter((p) => p.burned === 1)).toHaveLength(burnedTotal);
  });

  it('is deterministic across calls', () => {
    const big = scoreAll(makeFleetRecords(3000));
    const a = sampleScatter(big, (t) => t.power, (t) => t.risk.score);
    const b = sampleScatter(big, (t) => t.power, (t) => t.risk.score);
    expect(a.points.map((p) => p.id)).toEqual(b.points.map((p) => p.id));
  });

  it('computes r on the full set, not the thinned sample', () => {
    const big = scoreAll(makeFleetRecords(5000));
    const capped = sampleScatter(big, (t) => t.power, (t) => t.risk.score);
    const uncapped = sampleScatter(big, (t) => t.power, (t) => t.risk.score, { cap: 10_000 });
    expect(capped.pearsonR).toBeCloseTo(uncapped.pearsonR ?? 0, 10);
  });

  it('jitters discrete values without touching the underlying x', () => {
    const scatter = sampleScatter(fleet, (t) => t.criticality, (t) => t.risk.score, {
      jitter: 0.12,
    });
    for (const point of scatter.points) {
      expect(Math.abs(point.xJitter - point.x)).toBeLessThanOrEqual(0.12);
      expect([0, 1]).toContain(point.x);
    }
  });

  it('leaves x untouched when no jitter is requested', () => {
    const scatter = sampleScatter(fleet, (t) => t.power, (t) => t.risk.score);
    for (const point of scatter.points) expect(point.xJitter).toBe(point.x);
  });
});

describe('alerts', () => {
  it('returns nothing for an empty selection instead of throwing', () => {
    expect(computeAlerts([])).toEqual([]);
  });

  it('raises a Critical alert for every CRITICAL transformer, grouping the tail', () => {
    const alerts = computeAlerts(fleet);
    const criticalCount = fleet.filter((t) => t.risk.level === 'CRITICAL').length;
    const criticalAlerts = alerts.filter((a) => a.severity === 'Critical');

    if (criticalCount === 0) {
      expect(criticalAlerts).toHaveLength(0);
    } else {
      expect(criticalAlerts.length).toBeGreaterThan(0);
      // Individual alerts are capped; the remainder is summarised in one alert.
      expect(criticalAlerts.length).toBeLessThanOrEqual(16);
    }
  });

  it('derives the Info threshold from the fleet p99, not a hardcoded 500 users', () => {
    const alerts = computeAlerts(fleet);
    for (const alert of alerts.filter((a) => a.severity === 'Info')) {
      expect(alert.rule).toContain('p99');
      expect(alert.message).not.toContain('more than 500');
    }
  });

  it('only flags segments with at least 30 rows', () => {
    const alerts = computeAlerts(fleet);
    for (const alert of alerts.filter((a) => a.entityType === 'segment')) {
      expect(alert.rule).toContain('n >= 30');
    }
  });

  it('gives every alert a unique id and a stated rule', () => {
    const alerts = computeAlerts(fleet);
    expect(new Set(alerts.map((a) => a.id)).size).toBe(alerts.length);
    expect(alerts.every((a) => a.rule.length > 0)).toBe(true);
  });
});

describe('filter options', () => {
  it('derives the option lists from the data', () => {
    const options = computeFilterOptions(fleet);
    expect(options.locations).toEqual([0, 1]);
    expect(options.powerRanges).toHaveLength(POWER_RANGES.length);
    expect(options.clientTypes.length).toBeGreaterThan(0);
    expect(options.burningRateValues[0]).toBe(0);
  });
});
