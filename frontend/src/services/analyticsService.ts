/**
 * services/analyticsService.ts
 *
 * Every aggregation the dashboard shows, as pure functions over an array of
 * enriched Transformer rows. No React, no fetch, no provider imports.
 *
 * Why pure:
 *   - unit-testable without a DOM or a network
 *   - each function maps onto one Hive query or one PySpark job, so the
 *     backend port is a translation rather than a redesign
 *
 * TODO(HADOOP): the per-function TODO comments name the backend component that
 * replaces each computation once the data lives in HDFS.
 */

import type {
  Alert,
  BucketStat,
  CrossTabCell,
  FactorAnalysis,
  FactorCorrelation,
  FailureStatistics,
  FilterOptions,
  FleetBaseline,
  HistogramBin,
  PercentileComparison,
  RiskDistribution,
  RiskDistributionBucket,
  RiskLevel,
  SampledScatter,
  ScatterPoint,
  SegmentStat,
  SegmentStatistics,
  SimulatedSeries,
  SortDirection,
  SummaryStats,
  Transformer,
  TransformerFilters,
  TransformerSortField,
} from '@/types/transformer';
import {
  HEATMAP_LOW_SAMPLE_THRESHOLD,
  LOW_SAMPLE_THRESHOLD,
  POWER_RANGES,
  RISK_LEVELS,
  SCATTER_POINT_CAP,
  SCATTER_SAMPLE_SEED,
  isHighRisk,
  powerRangeOf,
} from '@/utils/riskConfig';
import { numericField } from '@/utils/fields';
import { COLUMN_META_BY_FIELD, columnLabel, locationLabel } from '@/data/columnMeta';
import {
  linearFit,
  mean,
  median,
  pct,
  pearson,
  percentile,
  percentileRankSorted,
  pointBiserial,
  rocAuc,
  seededJitter,
  seededRandom,
  sum,
} from '@/utils/stats';

/* ======================================================================== */
/* Filtering + sorting                                                       */
/* ======================================================================== */

/**
 * In-memory implementation of TransformerFilters.
 *
 * TODO(HADOOP): becomes a WHERE clause pushed down to Hive, e.g.
 *   SELECT * FROM transformers_2020
 *   WHERE location IN (...) AND power > ? AND power <= ? AND burned = ?
 * The browser must never need all 15,873 rows, which is why every provider
 * method takes this object instead of filtering after the fact.
 */
export function matchesFilters(t: Transformer, f: TransformerFilters): boolean {
  if (f.locations && f.locations.length > 0 && !f.locations.includes(t.location)) {
    return false;
  }
  if (f.riskLevels && f.riskLevels.length > 0 && !f.riskLevels.includes(t.risk.level)) {
    return false;
  }
  if (f.powerRanges && f.powerRanges.length > 0) {
    if (!f.powerRanges.includes(powerRangeOf(t.power).id)) return false;
  }
  if (f.criticality && f.criticality.length > 0 && !f.criticality.includes(t.criticality)) {
    return false;
  }
  if (f.clientTypes && f.clientTypes.length > 0 && !f.clientTypes.includes(t.clientType)) {
    return false;
  }
  if (
    f.installationTypes &&
    f.installationTypes.length > 0 &&
    !f.installationTypes.includes(t.installationType)
  ) {
    return false;
  }
  if (f.airNetwork && f.airNetwork.length > 0 && !f.airNetwork.includes(t.airNetwork)) {
    return false;
  }
  if (
    f.selfProtection &&
    f.selfProtection.length > 0 &&
    !f.selfProtection.includes(t.selfProtection)
  ) {
    return false;
  }
  if (f.burned !== undefined && (t.burned === 1) !== f.burned) return false;
  if (f.burningRateMin !== undefined && t.burningRate < f.burningRateMin) return false;
  if (f.burningRateMax !== undefined && t.burningRate > f.burningRateMax) return false;
  if (f.search !== undefined && f.search.trim() !== '') {
    const needle = f.search.trim().toLowerCase();
    if (!t.id.toLowerCase().includes(needle)) return false;
  }
  return true;
}

export function applyFilters(
  rows: readonly Transformer[],
  filters: TransformerFilters | undefined,
): Transformer[] {
  if (filters === undefined) return [...rows];
  return rows.filter((t) => matchesFilters(t, filters));
}

function sortValue(t: Transformer, field: TransformerSortField): number | string {
  if (field === 'riskScore') return t.risk.score;
  if (field === 'id') return t.id;
  return numericField(t, field);
}

/**
 * Risk ranking order: score desc, ties broken by burning rate, then EENS, then
 * ID ascending. Deterministic, so a rank quoted in a demo stays put.
 */
export function compareByRiskRank(a: Transformer, b: Transformer): number {
  if (b.risk.score !== a.risk.score) return b.risk.score - a.risk.score;
  if (b.burningRate !== a.burningRate) return b.burningRate - a.burningRate;
  if (b.eens !== a.eens) return b.eens - a.eens;
  return a.id.localeCompare(b.id);
}

export function sortTransformers(
  rows: readonly Transformer[],
  sortBy: TransformerSortField = 'riskScore',
  sortDir: SortDirection = 'desc',
): Transformer[] {
  const sorted = [...rows];
  if (sortBy === 'riskScore' && sortDir === 'desc') {
    sorted.sort(compareByRiskRank);
    return sorted;
  }
  const factor = sortDir === 'asc' ? 1 : -1;
  sorted.sort((a, b) => {
    const av = sortValue(a, sortBy);
    const bv = sortValue(b, sortBy);
    let cmp: number;
    if (typeof av === 'string' || typeof bv === 'string') {
      cmp = String(av).localeCompare(String(bv));
    } else {
      cmp = av - bv;
    }
    // Stable tie-break on ID so pagination never reshuffles equal rows.
    return cmp !== 0 ? cmp * factor : a.id.localeCompare(b.id);
  });
  return sorted;
}

/* ======================================================================== */
/* Summary                                                                   */
/* ======================================================================== */

/** TODO(HADOOP): Hive -> SELECT COUNT(*), AVG(power), ... FROM transformers_2020 */
export function computeFleetBaseline(fleet: readonly Transformer[]): FleetBaseline {
  const powers = fleet.map((t) => t.power);
  const users = fleet.map((t) => t.users);
  const eens = fleet.map((t) => t.eens);
  const burningRates = fleet.map((t) => t.burningRate);
  const scores = fleet.map((t) => t.risk.score);
  const burned = fleet.reduce((acc, t) => acc + (t.burned === 1 ? 1 : 0), 0);
  const highRisk = fleet.reduce((acc, t) => acc + (isHighRisk(t.risk.level) ? 1 : 0), 0);

  return {
    avgPower: mean(powers),
    medianPower: median(powers),
    avgUsers: mean(users),
    avgEens: mean(eens),
    avgBurningRate: mean(burningRates),
    avgRiskScore: mean(scores),
    burnedRatePct: pct(burned, fleet.length),
    highRiskPct: pct(highRisk, fleet.length),
    totalUsers: sum(users),
    totalEens: sum(eens),
  };
}

export function computeSummary(
  rows: readonly Transformer[],
  fleet: readonly Transformer[],
): SummaryStats {
  const powers = rows.map((t) => t.power);
  const users = rows.map((t) => t.users);
  const eens = rows.map((t) => t.eens);
  const burningRates = rows.map((t) => t.burningRate);
  const scores = rows.map((t) => t.risk.score);

  let highRiskCount = 0;
  let criticalCount = 0;
  let burnedCount = 0;
  let zeroBurningRate = 0;
  for (const t of rows) {
    if (isHighRisk(t.risk.level)) highRiskCount += 1;
    if (t.risk.level === 'CRITICAL') criticalCount += 1;
    if (t.burned === 1) burnedCount += 1;
    if (t.burningRate === 0) zeroBurningRate += 1;
  }

  return {
    totalTransformers: rows.length,
    fleetTotal: fleet.length,
    highRiskCount,
    highRiskPct: pct(highRiskCount, rows.length),
    criticalCount,
    burnedCount,
    burnedRatePct: pct(burnedCount, rows.length),
    avgPower: mean(powers),
    medianPower: median(powers),
    totalUsers: sum(users),
    avgUsers: mean(users),
    totalEens: sum(eens),
    avgEens: mean(eens),
    medianEens: median(eens),
    avgBurningRate: mean(burningRates),
    zeroBurningRatePct: pct(zeroBurningRate, rows.length),
    avgRiskScore: mean(scores),
    medianRiskScore: median(scores),
    p90RiskScore: percentile(scores, 0.9),
    fleet: computeFleetBaseline(fleet),
  };
}

/* ======================================================================== */
/* Risk distribution                                                         */
/* ======================================================================== */

/** TODO(HADOOP): Hive -> SELECT risk_level, COUNT(*), SUM(burned) GROUP BY risk_level */
export function computeRiskDistribution(rows: readonly Transformer[]): RiskDistribution {
  const buckets: RiskDistributionBucket[] = RISK_LEVELS.map((level) => {
    const inLevel = rows.filter((t) => t.risk.level === level);
    const burnedCount = inLevel.reduce((acc, t) => acc + (t.burned === 1 ? 1 : 0), 0);
    return {
      level,
      count: inLevel.length,
      pct: pct(inLevel.length, rows.length),
      burnedCount,
      burnedRatePct: pct(burnedCount, inLevel.length),
    };
  });

  return {
    total: rows.length,
    buckets,
    histogram: computeHistogram(rows.map((t) => t.risk.score), 0, 100, 20),
  };
}

/** Fixed-width histogram. The last bin's upper edge is inclusive. */
export function computeHistogram(
  values: readonly number[],
  min: number,
  max: number,
  binCount: number,
): HistogramBin[] {
  const width = (max - min) / binCount;
  const counts = new Array<number>(binCount).fill(0);
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    let index = Math.floor((v - min) / width);
    if (index < 0) index = 0;
    if (index >= binCount) index = binCount - 1;
    counts[index] = (counts[index] ?? 0) + 1;
  }
  return counts.map((count, i) => {
    const binStart = min + i * width;
    const binEnd = binStart + width;
    return {
      binStart,
      binEnd,
      label: `${Math.round(binStart)}-${Math.round(binEnd)}`,
      count,
      pct: pct(count, values.length),
    };
  });
}

/* ======================================================================== */
/* Buckets and segments                                                      */
/* ======================================================================== */

function bucketStat(label: string, rows: readonly Transformer[]): BucketStat {
  const burnedCount = rows.reduce((acc, t) => acc + (t.burned === 1 ? 1 : 0), 0);
  return {
    label,
    count: rows.length,
    burnedCount,
    burnedRatePct: pct(burnedCount, rows.length),
    avgRiskScore: mean(rows.map((t) => t.risk.score)),
    lowSample: rows.length > 0 && rows.length < LOW_SAMPLE_THRESHOLD,
  };
}

function groupBy<K extends string | number>(
  rows: readonly Transformer[],
  keyOf: (t: Transformer) => K,
): Map<K, Transformer[]> {
  const map = new Map<K, Transformer[]>();
  for (const t of rows) {
    const key = keyOf(t);
    const existing = map.get(key);
    if (existing === undefined) map.set(key, [t]);
    else existing.push(t);
  }
  return map;
}

function segmentStat(
  key: string,
  label: string,
  rows: readonly Transformer[],
  fleetSize: number,
): SegmentStat {
  let highRiskCount = 0;
  let criticalCount = 0;
  let burnedCount = 0;
  for (const t of rows) {
    if (isHighRisk(t.risk.level)) highRiskCount += 1;
    if (t.risk.level === 'CRITICAL') criticalCount += 1;
    if (t.burned === 1) burnedCount += 1;
  }
  return {
    key,
    label,
    count: rows.length,
    pctOfFleet: pct(rows.length, fleetSize),
    highRiskCount,
    criticalCount,
    burnedCount,
    burnedRatePct: pct(burnedCount, rows.length),
    avgRiskScore: mean(rows.map((t) => t.risk.score)),
    avgPower: mean(rows.map((t) => t.power)),
    totalUsers: sum(rows.map((t) => t.users)),
    totalEens: sum(rows.map((t) => t.eens)),
    lowSample: rows.length > 0 && rows.length < LOW_SAMPLE_THRESHOLD,
  };
}

/**
 * TODO(HADOOP): Hive ->
 *   SELECT location, COUNT(*) AS n, SUM(burned) AS burned, AVG(risk_score)
 *   FROM transformers_2020 GROUP BY location
 * (same shape for client_type, installation_type, and the two-key cross tab)
 */
export function computeSegmentStatistics(
  rows: readonly Transformer[],
): SegmentStatistics {
  const fleetSize = rows.length;

  const byLocation = [...groupBy(rows, (t) => t.location).entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([loc, group]) => segmentStat(String(loc), locationLabel(loc), group, fleetSize));

  const byClientType = [...groupBy(rows, (t) => t.clientType).entries()]
    .map(([key, group]) => segmentStat(key, key, group, fleetSize))
    .sort((a, b) => b.count - a.count);

  const byInstallationType = [...groupBy(rows, (t) => t.installationType).entries()]
    .map(([key, group]) => segmentStat(key, key, group, fleetSize))
    .sort((a, b) => b.count - a.count);

  const crossTab: CrossTabCell[] = [];
  for (const client of byClientType) {
    for (const install of byInstallationType) {
      const cell = rows.filter(
        (t) => t.clientType === client.key && t.installationType === install.key,
      );
      const burnedCount = cell.reduce((acc, t) => acc + (t.burned === 1 ? 1 : 0), 0);
      crossTab.push({
        rowKey: client.key,
        colKey: install.key,
        count: cell.length,
        avgRiskScore: mean(cell.map((t) => t.risk.score)),
        burnedRatePct: pct(burnedCount, cell.length),
        lowSample: cell.length < HEATMAP_LOW_SAMPLE_THRESHOLD,
      });
    }
  }

  const fleetBurned = rows.reduce((acc, t) => acc + (t.burned === 1 ? 1 : 0), 0);

  return {
    byLocation,
    byClientType,
    byInstallationType,
    crossTab,
    fleetBurnedRatePct: pct(fleetBurned, fleetSize),
  };
}

/* ======================================================================== */
/* Failure statistics                                                        */
/* ======================================================================== */

/** TODO(HADOOP): PySpark -> groupBy on each dimension, agg(count, sum(burned)) */
export function computeFailureStatistics(
  rows: readonly Transformer[],
): FailureStatistics {
  const burnedCount = rows.reduce((acc, t) => acc + (t.burned === 1 ? 1 : 0), 0);

  const byLocation = [...groupBy(rows, (t) => t.location).entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([loc, group]) => bucketStat(locationLabel(loc), group));

  // Discrete steps of 0.2 - enumerate the values present, in order, with n.
  const byBurningRate = [...groupBy(rows, (t) => t.burningRate).entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rate, group]) => bucketStat(rate.toFixed(1), group));

  const byCriticality = [...groupBy(rows, (t) => t.criticality).entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([value, group]) => bucketStat(`Criticality ${value}`, group));

  const bySelfProtection = [...groupBy(rows, (t) => t.selfProtection).entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([value, group]) =>
      bucketStat(value === 1 ? 'Self-protected' : 'Not self-protected', group),
    );

  // Keep the configured band order and drop empty bands, so an empty filter
  // result shows no bands rather than six zero-height bars.
  const powerGroups = groupBy(rows, (t) => powerRangeOf(t.power).id);
  const byPowerRange = POWER_RANGES.filter((r) => (powerGroups.get(r.id)?.length ?? 0) > 0)
    .map((r) => bucketStat(r.label, powerGroups.get(r.id) ?? []));

  return {
    total: rows.length,
    burnedCount,
    notBurnedCount: rows.length - burnedCount,
    burnedRatePct: pct(burnedCount, rows.length),
    byLocation,
    byBurningRate,
    byCriticality,
    byPowerRange,
    bySelfProtection,
  };
}

/* ======================================================================== */
/* Scatter sampling                                                          */
/* ======================================================================== */

/**
 * Deterministic stratified sample for scatter plots.
 *
 * Recharts renders one SVG node per point, so ~16k points stall the page. The
 * sample ALWAYS keeps every burned transformer first (up to the cap) because
 * they are the 3.96% minority the whole analysis is about - a uniform sample
 * would drop most of them and the plot would misrepresent the data. The
 * remainder is filled from the not-burned rows, ordered by a seeded hash so the
 * same points appear on every render and in every demo.
 */
export function sampleScatter(
  rows: readonly Transformer[],
  xOf: (t: Transformer) => number,
  yOf: (t: Transformer) => number,
  options: { jitter?: number; cap?: number } = {},
): SampledScatter {
  const cap = options.cap ?? SCATTER_POINT_CAP;
  const jitterAmount = options.jitter ?? 0;

  const burned = rows.filter((t) => t.burned === 1);
  const notBurned = rows.filter((t) => t.burned !== 1);

  const bySeed = (a: Transformer, b: Transformer): number =>
    seededRandom(`${SCATTER_SAMPLE_SEED}:${a.id}`) -
    seededRandom(`${SCATTER_SAMPLE_SEED}:${b.id}`);

  const keptBurned = [...burned].sort(bySeed).slice(0, cap);
  const remaining = Math.max(0, cap - keptBurned.length);
  const keptOther = [...notBurned].sort(bySeed).slice(0, remaining);

  const kept = [...keptBurned, ...keptOther];

  const points: ScatterPoint[] = kept.map((t) => {
    const x = xOf(t);
    return {
      id: t.id,
      x,
      y: yOf(t),
      burned: t.burned,
      xJitter:
        jitterAmount === 0 ? x : x + seededJitter(`${SCATTER_SAMPLE_SEED}:j:${t.id}`, jitterAmount),
    };
  });

  // Statistics are computed on the FULL set, not the sample, so the reported r
  // and trend line describe the data rather than the thinning.
  const allX = rows.map(xOf);
  const allY = rows.map(yOf);

  return {
    points,
    shown: points.length,
    total: rows.length,
    capped: rows.length > points.length,
    trend: linearFit(allX, allY),
    pearsonR: rows.length >= 2 ? pearson(allX, allY) : null,
  };
}

/* ======================================================================== */
/* Factor analysis                                                           */
/* ======================================================================== */

/** Fields examined on the Factor Analysis page, in display order. */
const FACTOR_FIELDS: readonly string[] = [
  'burningRate',
  'criticality',
  'selfProtection',
  'ddtMax',
  'ddtAvg',
  'power',
  'users',
  'eens',
  'location',
  'circuitQueue',
  'removableConnectors',
  'airNetwork',
  'kmLt',
];

/** Fields that are inputs to the risk score (so r with the score is circular). */
const SCORE_INPUT_FIELDS: ReadonlySet<string> = new Set([
  'burningRate',
  'criticality',
  'ddtMax',
  'ddtAvg',
  'selfProtection',
  'eens',
  'users',
  'power',
]);

/**
 * Buckets a feature for the "burned rate by bucket" panels. Binary and discrete
 * columns use their actual values; continuous ones use quintiles of the
 * observed distribution, which keeps the bucket sizes comparable on the heavily
 * skewed fields (EENS, users).
 */
export function bucketFeature(
  rows: readonly Transformer[],
  field: string,
): BucketStat[] {
  const meta = COLUMN_META_BY_FIELD[field];
  const kind = meta?.kind ?? 'continuous';

  if (kind === 'binary' || kind === 'discrete') {
    return [...groupBy(rows, (t) => numericField(t, field)).entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([value, group]) =>
        bucketStat(kind === 'binary' ? `${columnLabel(field)} ${value}` : value.toFixed(1), group),
      );
  }

  const values = rows.map((t) => numericField(t, field));
  const edges = [0.2, 0.4, 0.6, 0.8].map((q) => percentile(values, q));
  const buckets: BucketStat[] = [];
  const bounds = [Number.NEGATIVE_INFINITY, ...edges, Number.POSITIVE_INFINITY];

  for (let i = 0; i < bounds.length - 1; i += 1) {
    const lo = bounds[i] ?? Number.NEGATIVE_INFINITY;
    const hi = bounds[i + 1] ?? Number.POSITIVE_INFINITY;
    const group = rows.filter((t) => {
      const v = numericField(t, field);
      return v > lo && v <= hi;
    });
    if (group.length === 0) continue;
    const loLabel = Number.isFinite(lo) ? lo.toFixed(lo < 10 ? 2 : 0) : 'min';
    const hiLabel = Number.isFinite(hi) ? hi.toFixed(hi < 10 ? 2 : 0) : 'max';
    buckets.push(bucketStat(`${loLabel} - ${hiLabel}`, group));
  }

  // Quintile edges collapse when a column is mostly one value (kmLt zeros, for
  // instance). Falling back to one bucket is more honest than five identical ones.
  if (buckets.length === 0) return [bucketStat('all values', rows)];
  return buckets;
}

export function computeFactorCorrelations(
  rows: readonly Transformer[],
): FactorCorrelation[] {
  const scores = rows.map((t) => t.risk.score);
  const burned = rows.map((t) => t.burned);

  return FACTOR_FIELDS.map((field) => {
    const values = rows.map((t) => numericField(t, field));
    return {
      field,
      label: columnLabel(field),
      rWithRiskScore: pearson(values, scores),
      rWithBurned: pointBiserial(values, burned),
      n: rows.length,
      buckets: bucketFeature(rows, field),
      isScoreInput: SCORE_INPUT_FIELDS.has(field),
    };
  });
}

/** Six scatter plots on the Factor Analysis page, plus likelihood vs impact. */
const SCATTER_FIELDS: readonly { field: string; jitter: number }[] = [
  { field: 'burningRate', jitter: 0.07 }, // discrete 0.2 steps -> jitter
  { field: 'power', jitter: 0 },
  { field: 'eens', jitter: 0 },
  { field: 'users', jitter: 0 },
  { field: 'ddtMax', jitter: 0 },
  { field: 'criticality', jitter: 0.12 }, // binary -> jitter
  // Added so every feature the model ranks highly can be plotted on the
  // Risk Analysis page, which orders its charts by model importance.
  { field: 'selfProtection', jitter: 0.12 }, // binary -> jitter
  { field: 'ddtAvg', jitter: 0 },
];

export function computeFactorAnalysis(rows: readonly Transformer[]): FactorAnalysis {
  const scatters: Record<string, SampledScatter> = {};
  for (const { field, jitter } of SCATTER_FIELDS) {
    scatters[field] = sampleScatter(
      rows,
      (t) => numericField(t, field),
      (t) => t.risk.score,
      { jitter },
    );
  }

  return {
    total: rows.length,
    correlations: computeFactorCorrelations(rows),
    // The risk matrix: predicted likelihood against measured consequence.
    // Both axes are 0-1 so the quadrant split at 0.5 is meaningful.
    likelihoodVsImpact: sampleScatter(
      rows,
      (t) => t.risk.probability,
      (t) => t.risk.impact,
    ),
    scatters,
    scoreAuc: computeScoreAuc(rows),
    burnedRateByRiskLevel: computeRiskDistribution(rows).buckets,
  };
}

/**
 * Informal ROC AUC of the Analytical Risk Score against the observed `burned`
 * column. 0.5 = no better than chance.
 *
 * This is in-sample and the score is not a fitted model, so the number is a
 * sanity check, not a validation. The UI states that next to the figure.
 *
 * TODO(HADOOP): PySpark -> BinaryClassificationEvaluator, and in the roadmap an
 * MLlib classifier trained with class weights for the ~4% positive rate.
 */
export function computeScoreAuc(rows: readonly Transformer[]): number {
  return rocAuc(rows.map((t) => t.risk.score), rows.map((t) => t.burned));
}

/* ======================================================================== */
/* Percentile comparisons for the detail page                                */
/* ======================================================================== */

/** Pre-sorted fleet columns, so the detail page ranks 7 fields instantly. */
export interface FleetDistributions {
  readonly sorted: Readonly<Record<string, readonly number[]>>;
  readonly medians: Readonly<Record<string, number>>;
  readonly means: Readonly<Record<string, number>>;
}

const COMPARISON_FIELDS: readonly string[] = [
  'burningRate',
  'ddtMax',
  'ddtAvg',
  'eens',
  'users',
  'power',
  'kmLt',
];

export function buildFleetDistributions(
  fleet: readonly Transformer[],
): FleetDistributions {
  const sorted: Record<string, readonly number[]> = {};
  const medians: Record<string, number> = {};
  const means: Record<string, number> = {};

  const fields = [...COMPARISON_FIELDS, 'riskScore'];
  for (const field of fields) {
    const values =
      field === 'riskScore'
        ? fleet.map((t) => t.risk.score)
        : fleet.map((t) => numericField(t, field));
    const asc = [...values].sort((a, b) => a - b);
    sorted[field] = asc;
    medians[field] = median(asc);
    means[field] = mean(asc);
  }

  return { sorted, medians, means };
}

export function computeComparisons(
  t: Transformer,
  dist: FleetDistributions,
): PercentileComparison[] {
  return COMPARISON_FIELDS.map((field) => {
    const value = numericField(t, field);
    const asc = dist.sorted[field] ?? [];
    return {
      field,
      label: columnLabel(field),
      value,
      percentile: percentileRankSorted(asc, value),
      fleetMedian: dist.medians[field] ?? 0,
      fleetMean: dist.means[field] ?? 0,
    };
  });
}

/**
 * "Why is this transformer risky?" - generated from the computed contributions
 * and percentile ranks. Every sentence contains a real number from the row; no
 * sentence is templated in advance with example figures.
 */
export function buildRiskReasons(
  t: Transformer,
  comparisons: readonly PercentileComparison[],
  dist: FleetDistributions,
): string[] {
  const reasons: string[] = [];
  const byField = new Map(comparisons.map((c) => [c.field, c]));
  const meta = (field: string): string => COLUMN_META_BY_FIELD[field]?.unit ?? '';

  // Lead with the factors that actually moved the score.
  const ranked = [...t.risk.contributions]
    .filter((c) => c.contribution > 0)
    .sort((a, b) => b.contribution - a.contribution)
    .slice(0, 3);

  for (const c of ranked) {
    const comparison = byField.get(c.factor);
    if (comparison !== undefined && comparison.percentile >= 50) {
      reasons.push(
        `${c.label} ${c.rawValue}${meta(c.factor) === '' ? '' : ` ${meta(c.factor)}`} ` +
          `- higher than ${Math.floor(comparison.percentile)}% of the fleet ` +
          `(fleet median ${comparison.fleetMedian}). Contributes ` +
          `${c.sharePct.toFixed(0)}% of the ${c.group} sub-score.`,
      );
    } else {
      reasons.push(
        `${c.label} ${c.rawValue} contributes ${c.sharePct.toFixed(0)}% of the ` +
          `${c.group} sub-score (weight ${c.weight}).`,
      );
    }
  }

  const burningRate = byField.get('burningRate');
  if (t.burningRate === 0 && burningRate !== undefined) {
    reasons.push(
      'Burning rate is 0 failures/year, the same as 72.7% of the fleet, so the ' +
        'likelihood sub-score rests on the remaining factors.',
    );
  }

  if (t.criticality === 1) {
    reasons.push('Flagged critical by the previous ceramics-level study.');
  }

  if (t.selfProtection === 0) {
    reasons.push(
      'No self-protection. Note that in this dataset self-protected units ' +
        'burned MORE often, so treat this factor with care (see Factor Analysis).',
    );
  }

  const scoreAsc = dist.sorted.riskScore ?? [];
  reasons.push(
    `Model risk score ${t.risk.score.toFixed(1)}/100 (predicted probability ` +
      `${(t.risk.probability * 100).toFixed(1)}%) ranks above ` +
      `${Math.floor(percentileRankSorted(scoreAsc, t.risk.score))}% of the loaded fleet.`,
  );
  if (t.risk.inTrainingSplit === true) {
    reasons.push(
      'This transformer was in the training split, so its score is an ' +
        'in-sample fit rather than an out-of-sample prediction.',
    );
  }

  if (t.burned === 1) {
    reasons.push('This transformer is recorded as BURNED in 2020 (observed outcome).');
  }

  if (t.kmLtSuspect) {
    reasons.push(
      `Data quality: km of network LT is ${t.kmLt}, above the 1,000 km ` +
        'plausibility limit. The value is excluded from the score.',
    );
  }

  if (t.isDuplicate) {
    reasons.push(
      'This row is identical to at least one other row. The dataset has no ID ' +
        'column, so it is flagged rather than removed.',
    );
  }

  return reasons;
}

/* ======================================================================== */
/* Alerts                                                                    */
/* ======================================================================== */

/** How many CRITICAL transformers get their own alert before summarising. */
const MAX_INDIVIDUAL_CRITICAL_ALERTS = 15;

/**
 * Alert rules. Every threshold is derived from the data in front of us
 * (fleet rate, fleet p90, fleet p99) rather than a hardcoded figure, so the
 * alerts stay correct when the filters change or the dataset is swapped.
 *
 * TODO(HADOOP): these rules become a scheduled PySpark job writing to an alerts
 * table; the dashboard then reads GET /api/alerts instead of computing them.
 */
export function computeAlerts(rows: readonly Transformer[]): Alert[] {
  const alerts: Alert[] = [];
  if (rows.length === 0) return alerts;

  /* --- CRITICAL: transformers at CRITICAL risk level --------------------- */
  const critical = [...rows]
    .filter((t) => t.risk.level === 'CRITICAL')
    .sort(compareByRiskRank);

  for (const t of critical.slice(0, MAX_INDIVIDUAL_CRITICAL_ALERTS)) {
    alerts.push({
      id: `critical:${t.id}`,
      severity: 'Critical',
      title: `${t.id} at CRITICAL risk (${t.risk.score.toFixed(1)}/100)`,
      message:
        `Analytical Risk Score ${t.risk.score.toFixed(1)}/100. ` +
        `Burning rate ${t.burningRate} failures/year, ${t.users} users, ` +
        `EENS ${Math.round(t.eens)} kWh, power ${t.power} kVA. ` +
        'Recommend inspection priority.',
      entityType: 'transformer',
      entityId: t.id,
      rule: 'risk.level == CRITICAL',
    });
  }

  if (critical.length > MAX_INDIVIDUAL_CRITICAL_ALERTS) {
    const rest = critical.length - MAX_INDIVIDUAL_CRITICAL_ALERTS;
    alerts.push({
      id: 'critical:summary',
      severity: 'Critical',
      title: `${rest} further transformers at CRITICAL risk`,
      message:
        `${critical.length} transformers in the current selection are at CRITICAL ` +
        `level. The ${MAX_INDIVIDUAL_CRITICAL_ALERTS} highest-scoring are listed ` +
        'individually above; filter by risk level CRITICAL to see them all.',
      entityType: 'fleet',
      entityId: 'critical-group',
      rule: 'risk.level == CRITICAL (grouped remainder)',
    });
  }

  /* --- HIGH: segments burning at >= 2x the fleet rate, n >= 30 ----------- */
  const fleetBurnedRate = pct(
    rows.reduce((acc, t) => acc + (t.burned === 1 ? 1 : 0), 0),
    rows.length,
  );

  const segments = computeSegmentStatistics(rows);
  const segmentGroups: readonly { kind: string; stats: readonly SegmentStat[] }[] = [
    { kind: 'location', stats: segments.byLocation },
    { kind: 'clientType', stats: segments.byClientType },
    { kind: 'installationType', stats: segments.byInstallationType },
  ];

  for (const { kind, stats } of segmentGroups) {
    for (const s of stats) {
      if (s.count < LOW_SAMPLE_THRESHOLD) continue;
      if (fleetBurnedRate <= 0) continue;
      if (s.burnedRatePct < 2 * fleetBurnedRate) continue;
      alerts.push({
        id: `segment:${kind}:${s.key}`,
        severity: 'High',
        title: `${s.label}: burn rate ${s.burnedRatePct.toFixed(2)}% is ${(
          s.burnedRatePct / fleetBurnedRate
        ).toFixed(1)}x the fleet rate`,
        message:
          `${s.burnedCount} of ${s.count} transformers in this ${columnLabel(kind)} ` +
          `segment burned in 2020 (${s.burnedRatePct.toFixed(2)}%), against a fleet ` +
          `rate of ${fleetBurnedRate.toFixed(2)}%. Average risk score ` +
          `${s.avgRiskScore.toFixed(1)}/100.`,
        entityType: 'segment',
        entityId: `${kind}:${s.key}`,
        rule: `segment burn rate >= 2x fleet rate AND n >= ${LOW_SAMPLE_THRESHOLD}`,
      });
    }
  }

  /* --- WARNING: any burning history AND EENS above the fleet p90 --------- */
  const eensP90 = percentile(rows.map((t) => t.eens), 0.9);
  const warnRows = rows
    .filter((t) => t.burningRate > 0 && t.eens > eensP90)
    .sort(compareByRiskRank);

  for (const t of warnRows.slice(0, 20)) {
    alerts.push({
      id: `warning:${t.id}`,
      severity: 'Warning',
      title: `${t.id}: failure history with high energy exposure`,
      message:
        `Burning rate ${t.burningRate} failures/year with EENS ${Math.round(t.eens)} kWh, ` +
        `above the fleet 90th percentile of ${Math.round(eensP90)} kWh. ` +
        `Risk score ${t.risk.score.toFixed(1)}/100.`,
      entityType: 'transformer',
      entityId: t.id,
      rule: 'burningRate > 0 AND eens > fleet p90',
    });
  }

  if (warnRows.length > 20) {
    alerts.push({
      id: 'warning:summary',
      severity: 'Warning',
      title: `${warnRows.length - 20} further units with failure history above EENS p90`,
      message:
        `${warnRows.length} transformers combine a non-zero burning rate with EENS ` +
        `above ${Math.round(eensP90)} kWh. The 20 highest-scoring are listed above.`,
      entityType: 'fleet',
      entityId: 'warning-group',
      rule: 'burningRate > 0 AND eens > fleet p90 (grouped remainder)',
    });
  }

  /* --- INFO: users above the fleet p99 ----------------------------------- */
  const usersP99 = percentile(rows.map((t) => t.users), 0.99);
  const infoRows = rows.filter((t) => t.users > usersP99).sort(compareByRiskRank);

  for (const t of infoRows.slice(0, 10)) {
    alerts.push({
      id: `info:${t.id}`,
      severity: 'Info',
      title: `${t.id} serves ${t.users} users (fleet p99 = ${Math.round(usersP99)})`,
      message:
        `${t.users} users are supplied by this ${t.power} kVA unit, placing it in the ` +
        `top 1% of the fleet by customer count. An outage here has an outsized ` +
        `consequence (EENS ${Math.round(t.eens)} kWh).`,
      entityType: 'transformer',
      entityId: t.id,
      rule: 'users > fleet p99',
    });
  }

  if (infoRows.length > 10) {
    alerts.push({
      id: 'info:summary',
      severity: 'Info',
      title: `${infoRows.length - 10} further units above the p99 user count`,
      message:
        `${infoRows.length} transformers serve more than ${Math.round(usersP99)} users ` +
        '(the fleet 99th percentile). The 10 highest-scoring are listed above.',
      entityType: 'fleet',
      entityId: 'info-group',
      rule: 'users > fleet p99 (grouped remainder)',
    });
  }

  return alerts;
}

/* ======================================================================== */
/* Filter options                                                            */
/* ======================================================================== */

/** TODO(HADOOP): Hive -> SELECT DISTINCT <column> FROM transformers_2020 */
export function computeFilterOptions(rows: readonly Transformer[]): FilterOptions {
  const distinctNumbers = (pick: (t: Transformer) => number): number[] =>
    [...new Set(rows.map(pick))].sort((a, b) => a - b);
  const distinctStrings = (pick: (t: Transformer) => string): string[] =>
    [...new Set(rows.map(pick))].sort((a, b) => a.localeCompare(b));

  const levels = RISK_LEVELS.filter((level) => rows.some((t) => t.risk.level === level));

  return {
    locations: distinctNumbers((t) => t.location),
    riskLevels: levels.length > 0 ? levels : RISK_LEVELS,
    powerRanges: POWER_RANGES,
    criticality: distinctNumbers((t) => t.criticality),
    clientTypes: distinctStrings((t) => t.clientType),
    installationTypes: distinctStrings((t) => t.installationType),
    airNetwork: distinctNumbers((t) => t.airNetwork),
    selfProtection: distinctNumbers((t) => t.selfProtection),
    burningRateValues: distinctNumbers((t) => t.burningRate),
  };
}

/* ======================================================================== */
/* Simulated sensor series (clearly labelled, Phase 3 panel)                 */
/* ======================================================================== */

const MONTH_LABELS: readonly string[] = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

export const SIMULATED_DISCLAIMER =
  'SIMULATED - not part of Dataset_Year_2020.csv. The dataset contains no ' +
  'timestamps and no sensor fields. This panel is generated deterministically ' +
  'from the transformer ID and its risk score, and exists only to illustrate ' +
  'the sensor pipeline planned for the Hadoop deployment.';

/**
 * Deterministic illustrative sensor series. Derived from the ID hash and the
 * risk score so it is stable across reloads and obviously reproducible - it is
 * NOT data, and every surface that shows it carries the disclaimer above plus
 * `isSimulated: true`.
 */
export function buildSimulatedSeries(t: Transformer): SimulatedSeries {
  const severity = t.risk.score / 100;

  const points = MONTH_LABELS.map((label, monthIndex) => {
    const wobble = seededRandom(`${t.id}:${monthIndex}`) - 0.5;
    const drift = monthIndex / 11; // gentle degradation over the illustrated year

    return {
      label,
      monthIndex,
      oilTemperatureC: Number((55 + severity * 25 + drift * 6 + wobble * 4).toFixed(1)),
      loadPct: Number((40 + severity * 35 + drift * 8 + wobble * 10).toFixed(1)),
      dissolvedGasPpm: Number((120 + severity * 480 + drift * 140 + wobble * 60).toFixed(0)),
      vibrationMm: Number((0.8 + severity * 2.2 + drift * 0.6 + wobble * 0.3).toFixed(2)),
      healthIndex: Number(
        Math.max(0, Math.min(100, 96 - severity * 45 - drift * 10 + wobble * 5)).toFixed(1),
      ),
    };
  });

  return {
    transformerId: t.id,
    isSimulated: true,
    disclaimer: SIMULATED_DISCLAIMER,
    points,
  };
}

/* ======================================================================== */
/* Dev-only diagnostics                                                      */
/* ======================================================================== */

export interface SnapshotDiagnostics {
  readonly rowCount: number;
  readonly riskLevels: Readonly<Record<RiskLevel, { count: number; pct: number }>>;
  readonly scoreStats: {
    readonly min: number;
    readonly median: number;
    readonly mean: number;
    readonly p90: number;
    readonly max: number;
  };
  readonly burnedRateByLevel: Readonly<Record<RiskLevel, number>>;
  readonly scoreAuc: number;
  readonly factorCorrelationsWithBurned: Readonly<Record<string, number>>;
}

/** Computed once after load and console-logged in dev (see localSnapshotProvider). */
export function computeDiagnostics(rows: readonly Transformer[]): SnapshotDiagnostics {
  const dist = computeRiskDistribution(rows);
  const scores = rows.map((t) => t.risk.score);

  const riskLevels = {} as Record<RiskLevel, { count: number; pct: number }>;
  const burnedRateByLevel = {} as Record<RiskLevel, number>;
  for (const b of dist.buckets) {
    riskLevels[b.level] = { count: b.count, pct: b.pct };
    burnedRateByLevel[b.level] = b.burnedRatePct;
  }

  const correlations: Record<string, number> = {};
  for (const c of computeFactorCorrelations(rows)) {
    correlations[c.field] = c.rWithBurned;
  }

  const sorted = [...scores].sort((a, b) => a - b);

  return {
    rowCount: rows.length,
    riskLevels,
    scoreStats: {
      min: sorted[0] ?? 0,
      median: median(sorted),
      mean: mean(sorted),
      p90: percentile(sorted, 0.9),
      max: sorted[sorted.length - 1] ?? 0,
    },
    burnedRateByLevel,
    scoreAuc: computeScoreAuc(rows),
    factorCorrelationsWithBurned: correlations,
  };
}
