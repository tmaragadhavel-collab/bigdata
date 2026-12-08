/**
 * utils/riskConfig.ts
 *
 * THE SINGLE PLACE where the Analytical Risk Score is configured. Every weight,
 * cap, threshold and direction lives here; riskCalculator.ts only applies them,
 * and the Risk Analysis page renders this file's contents as a table so what the
 * reviewer sees is literally what the code uses.
 *
 * WHAT THIS SCORE IS
 *   A transparent, weighted, rule-based index in [0, 100] combining a
 *   LIKELIHOOD sub-score (how likely a failure is) with an IMPACT sub-score
 *   (what it would cost if it happened).
 *
 * WHAT THIS SCORE IS NOT
 *   It is not a trained model and not a validated failure predictor. No weight
 *   here was fitted to the `burned` column, and none may be tuned to make the
 *   charts look better. In this dataset every feature's correlation with
 *   `burned` is weak (|r| <= 0.20), so a prioritisation index is the honest
 *   ceiling of what the data supports.
 */

import type { RiskGroup, RiskLevel, PowerRange } from '@/types/transformer';

/** How a binary flag is read: does a 1 reduce risk, or raise it? */
export type BinaryDirection = 'protective' | 'risk_increasing';

export interface FactorConfig {
  readonly field: string;
  readonly label: string;
  readonly group: RiskGroup;
  /** 0 excludes the factor entirely while keeping it documented and visible. */
  readonly weight: number;
  readonly normalization: 'minmax' | 'log-minmax' | 'binary' | 'hard-cap-minmax';
  /** Percentile used as the normalisation ceiling (outliers clip to 1). */
  readonly percentileCap?: number;
  /** Fixed ceiling, used where the scale is known a priori (burning rate 1.6). */
  readonly hardCap?: number;
  readonly direction?: BinaryDirection;
  /** Why this weight, and why this normalisation. Shown in the weights table. */
  readonly rationale: string;
  readonly excluded?: boolean;
}

export interface RiskLevelThresholds {
  /** score <= low  -> LOW */
  readonly low: number;
  /** score <= medium -> MEDIUM */
  readonly medium: number;
  /** score <= high -> HIGH, else CRITICAL */
  readonly high: number;
}

export interface RiskConfig {
  readonly likelihoodFactors: readonly FactorConfig[];
  readonly impactFactors: readonly FactorConfig[];
  readonly thresholds: RiskLevelThresholds;
  /** sqrt(L*I) - a geometric mean, so a near-zero sub-score pulls the whole
   *  score down. A transformer that cannot fail, or whose failure costs
   *  nothing, is not a maintenance priority. */
  readonly combination: 'geometric-mean';
}

export const RISK_CONFIG: RiskConfig = {
  likelihoodFactors: [
    {
      field: 'burningRate',
      label: 'Burning Rate',
      group: 'likelihood',
      weight: 0.35,
      normalization: 'hard-cap-minmax',
      hardCap: 1.6,
      rationale:
        'Highest likelihood weight: it is the only column that directly records ' +
        'past failure behaviour. Normalised against the known scale maximum (1.6) ' +
        'rather than a percentile, because 72.7% of the fleet is exactly 0 and a ' +
        'percentile cap would collapse the scale.',
    },
    {
      field: 'criticality',
      label: 'Criticality',
      group: 'likelihood',
      weight: 0.25,
      normalization: 'binary',
      direction: 'risk_increasing',
      rationale:
        'Binary engineering judgement from a previous ceramics-level study; a 1 ' +
        'raises likelihood directly.',
    },
    {
      field: 'ddtMax',
      label: 'Max Discharge Density',
      group: 'likelihood',
      weight: 0.2,
      normalization: 'minmax',
      percentileCap: 99,
      rationale:
        'Peak lightning exposure. Capped at p99 so a handful of extreme cells do ' +
        'not flatten everyone else.',
    },
    {
      field: 'ddtAvg',
      label: 'Avg Discharge Density',
      group: 'likelihood',
      weight: 0.1,
      normalization: 'minmax',
      percentileCap: 99,
      rationale:
        'Sustained lightning exposure. Weighted below ddtMax because the two are ' +
        'closely related and peak exposure is the damaging event.',
    },
    {
      field: 'selfProtection',
      label: 'Self Protection',
      group: 'likelihood',
      weight: 0.1,
      normalization: 'binary',
      // Engineering default: protection present -> lower likelihood.
      // THE DATA DISAGREES (r = +0.20 with `burned`, the strongest in the set).
      // The direction is left configurable and the Factor Analysis page shows
      // the observed burn rate for 0 vs 1 side by side so the decision is the
      // reviewer's, made with the evidence visible, not hidden in a constant.
      direction: 'protective',
      rationale:
        'Engineering default assumes protection lowers likelihood. The observed ' +
        'data points the other way (+0.20 with burned, the strongest association ' +
        'in the dataset). Direction is configurable; Factor Analysis shows the ' +
        'observed burn rate for 0 vs 1 so you can judge for yourself.',
    },
    /* ---- documented, deliberately excluded (weight 0) ---- */
    {
      field: 'airNetwork',
      label: 'Air Network',
      group: 'likelihood',
      weight: 0,
      normalization: 'binary',
      direction: 'risk_increasing',
      excluded: true,
      rationale:
        'EXCLUDED: 99.8% of rows are 1, so the column is effectively constant and ' +
        'can only add a flat offset to every score.',
    },
    {
      field: 'kmLt',
      label: 'km of Network LT',
      group: 'likelihood',
      weight: 0,
      normalization: 'minmax',
      percentileCap: 99,
      excluded: true,
      rationale:
        'EXCLUDED: ~5,395 values exceed 1,000 km (up to 717,125), a probable ' +
        'decimal-separator artifact. Scoring on a column we cannot trust would ' +
        'launder a data-quality problem into a maintenance decision.',
    },
    {
      field: 'circuitQueue',
      label: 'Circuit Queue',
      group: 'likelihood',
      weight: 0,
      normalization: 'binary',
      direction: 'risk_increasing',
      excluded: true,
      rationale:
        'EXCLUDED by default: plausible as an exposure proxy but no documented ' +
        'physical mechanism and no observed association here. Set a weight to enable.',
    },
    {
      field: 'removableConnectors',
      label: 'Removable Connectors',
      group: 'likelihood',
      weight: 0,
      normalization: 'binary',
      direction: 'risk_increasing',
      excluded: true,
      rationale:
        'EXCLUDED by default: a near 50/50 split with no observed association ' +
        'with burning. Set a weight to enable.',
    },
  ],

  impactFactors: [
    {
      field: 'eens',
      label: 'EENS',
      group: 'impact',
      weight: 0.5,
      normalization: 'log-minmax',
      percentileCap: 99,
      rationale:
        'The most direct consequence measure in the dataset: energy customers ' +
        'lose. log1p + p99 cap because the range spans 81 to 54,000 kWh with a ' +
        'median near 400.',
    },
    {
      field: 'users',
      label: 'Users',
      group: 'impact',
      weight: 0.3,
      normalization: 'log-minmax',
      percentileCap: 99,
      rationale:
        'How many customers are affected. Log-scaled: the step from 1 to 10 users ' +
        'matters far more than 300 to 310.',
    },
    {
      field: 'power',
      label: 'Power',
      group: 'impact',
      weight: 0.2,
      normalization: 'log-minmax',
      percentileCap: 99,
      rationale:
        'Asset value and replacement effort. Lowest impact weight because it ' +
        'partly duplicates the users/EENS signal.',
    },
  ],

  // Bands over the MODEL probability (x100). These must stay identical to
  // DEFAULT_BANDS in backend/ml/score_dataset.py, which assigns the levels
  // stored in HDFS - if they diverge, the dashboard would label a score
  // differently from the data it is reading.
  //
  // They are not the old formula's 30/60/80. Those were chosen for a
  // geometric-mean index; the model's probabilities have a different shape
  // (min 1.3, median 28.9, p90 55.0, max 93.0), and 30/60/80 would have left
  // CRITICAL nearly empty. 20/45/70 populates all four bands.
  thresholds: { low: 20, medium: 45, high: 70 },

  combination: 'geometric-mean',
};

/** Every configured factor, included or not, in display order. */
export const ALL_FACTORS: readonly FactorConfig[] = [
  ...RISK_CONFIG.likelihoodFactors,
  ...RISK_CONFIG.impactFactors,
];

/** Factors with a non-zero weight - the ones that actually move the score. */
export const ACTIVE_FACTORS: readonly FactorConfig[] = ALL_FACTORS.filter(
  (f) => f.weight > 0,
);

export const RISK_LEVELS: readonly RiskLevel[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

/** Risk level from a score. Always paired with a text label in the UI - never
 *  colour alone - so the bands stay readable for colour-blind reviewers. */
export function riskLevelFromScore(score: number): RiskLevel {
  const rounded = Math.round(score);
  const { low, medium, high } = RISK_CONFIG.thresholds;
  if (rounded <= low) return 'LOW';
  if (rounded <= medium) return 'MEDIUM';
  if (rounded <= high) return 'HIGH';
  return 'CRITICAL';
}

/** Inclusive display range for each level, derived from the thresholds. */
export function riskLevelRange(level: RiskLevel): { min: number; max: number } {
  const { low, medium, high } = RISK_CONFIG.thresholds;
  switch (level) {
    case 'LOW':
      return { min: 0, max: low };
    case 'MEDIUM':
      return { min: low + 1, max: medium };
    case 'HIGH':
      return { min: medium + 1, max: high };
    case 'CRITICAL':
      return { min: high + 1, max: 100 };
  }
}

/** HIGH and CRITICAL together are what the dashboard calls "high risk". */
export function isHighRisk(level: RiskLevel): boolean {
  return level === 'HIGH' || level === 'CRITICAL';
}

/**
 * Power bands, adapted to the real distribution (median 15 kVA, very few units
 * above 150). Upper bound is INCLUSIVE, lower bound exclusive, so the bands
 * tile the range without overlap: a 25 kVA unit is in "10-25", not "25-50".
 */
export const POWER_RANGES: readonly PowerRange[] = [
  { id: 'le10', label: '<= 10 kVA', min: null, max: 10 },
  { id: '10-25', label: '10-25 kVA', min: 10, max: 25 },
  { id: '25-50', label: '25-50 kVA', min: 25, max: 50 },
  { id: '50-100', label: '50-100 kVA', min: 50, max: 100 },
  { id: '100-250', label: '100-250 kVA', min: 100, max: 250 },
  { id: 'gt250', label: '> 250 kVA', min: 250, max: null },
];

export function powerRangeOf(power: number): PowerRange {
  for (const range of POWER_RANGES) {
    const aboveMin = range.min === null || power > range.min;
    const belowMax = range.max === null || power <= range.max;
    if (aboveMin && belowMax) return range;
  }
  // Unreachable: the bands tile (-inf, +inf). Kept for exhaustiveness.
  return POWER_RANGES[POWER_RANGES.length - 1] as PowerRange;
}

/** Groups smaller than this are marked "low sample" in tables and charts. */
export const LOW_SAMPLE_THRESHOLD = 30;

/** Heatmap cells below this count are greyed out. */
export const HEATMAP_LOW_SAMPLE_THRESHOLD = 20;

/** Scatter plots are capped at this many SVG points for render performance. */
export const SCATTER_POINT_CAP = 2000;

/** Seed for the deterministic stratified scatter sample. */
export const SCATTER_SAMPLE_SEED = 42;
