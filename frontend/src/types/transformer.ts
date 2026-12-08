/**
 * types/transformer.ts
 *
 * The data contract shared by components, hooks, api.ts and BOTH providers
 * (LocalSnapshotProvider now, HadoopTransformerDataProvider later). Nothing in
 * here is specific to the local snapshot: a Hive/PySpark backend can return
 * exactly these shapes as JSON.
 */

/* ------------------------------------------------------------------ records */

/** One row of Dataset_Year_2020.csv, as produced by scripts/prepare_data.py. */
export interface TransformerRecord {
  /** Row-order ID (TR-00001 ...). The dataset has no ID column. */
  readonly id: string;
  readonly rowIndex: number;

  /** Binary, meaning undocumented. Displayed as "Location 0" / "Location 1". */
  readonly location: number;
  /** kVA. */
  readonly power: number;
  readonly selfProtection: number;
  /** Rays/km2-year. */
  readonly ddtAvg: number;
  /** Rays/km2-year. */
  readonly ddtMax: number;
  /** Failures/year, discrete steps of 0.2 in [0, 1.6]. */
  readonly burningRate: number;
  readonly criticality: number;
  readonly removableConnectors: number;
  readonly clientType: string;
  readonly users: number;
  /** Expected Energy Not Supplied, kWh. */
  readonly eens: number;
  readonly installationType: string;
  /** Effectively constant (99.8% are 1) - display only. */
  readonly airNetwork: number;
  readonly circuitQueue: number;
  /** Raw value kept as-is even when implausible; see kmLtSuspect. */
  readonly kmLt: number;
  /** Observed 2020 outcome. Ground truth, never a score input. */
  readonly burned: number;

  /** kmLt > 1000, i.e. almost certainly a decimal-separator artifact. */
  readonly kmLtSuspect: boolean;
  /** This row is identical to at least one other row. Flagged, never dropped. */
  readonly isDuplicate: boolean;
}

/* -------------------------------------------------------------------- risk */

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type RiskGroup = 'likelihood' | 'impact';

/** One factor's contribution to the Analytical Risk Score. */
export interface RiskContribution {
  readonly factor: string;
  readonly label: string;
  readonly group: RiskGroup;
  /** Value straight from the dataset. */
  readonly rawValue: number;
  /** Value after normalisation to [0, 1]. */
  readonly normalized: number;
  readonly weight: number;
  /** weight * normalized - the factor's share of its sub-score. */
  readonly contribution: number;
  /** contribution as a percentage of its sub-score (0 when the sub-score is 0). */
  readonly sharePct: number;
  /** True when the raw value was clipped by a p99 or hard cap. */
  readonly capped: boolean;
}

/**
 * Risk for one transformer, as produced by the trained model.
 *
 * This replaced a formula-based index. There is no longer a likelihood/impact
 * decomposition, because the model does not produce one - inventing a split
 * would be a story about the number rather than the number itself.
 */
export interface RiskAssessment {
  /** 0-100: the model's probability for 'burned during 2020', x100. */
  readonly score: number;
  readonly level: RiskLevel;
  /** The raw probability in 0-1. This is the LIKELIHOOD axis. */
  readonly probability: number;
  /**
   * Consequence index in 0-1 from EENS, users served and power - how bad a
   * failure here would be. Measured from what sits downstream, NOT predicted,
   * and deliberately not blended into the risk score.
   */
  readonly impact: number;
  /** Which model version produced this score. */
  readonly modelVersion: string | null;
  /**
   * True when this row was in the model's training split, so its score is an
   * in-sample fit rather than an out-of-sample prediction. Null when the
   * split could not be reconstructed.
   */
  readonly inTrainingSplit: boolean | null;
  /** Per-feature explanation, when the backend has been asked for one. */
  readonly contributions: readonly RiskContribution[];
}

/** A dataset row enriched with its risk assessment. The app's working unit. */
export interface Transformer extends TransformerRecord {
  readonly risk: RiskAssessment;
}

/** Where a value sits in the fleet, for the "why is this risky?" explanations. */
export interface PercentileComparison {
  readonly field: string;
  readonly label: string;
  readonly value: number;
  /** 0-100: share of the fleet at or below this value. */
  readonly percentile: number;
  readonly fleetMedian: number;
  readonly fleetMean: number;
}

export interface TransformerDetail {
  readonly transformer: Transformer;
  /** 1-based position in the risk ranking of the whole loaded fleet. */
  readonly rank: number;
  readonly fleetSize: number;
  readonly comparisons: readonly PercentileComparison[];
  /** Plain-sentence reasons generated from rules + percentile ranks. */
  readonly riskReasons: readonly string[];
  readonly previousId: string | null;
  readonly nextId: string | null;
}

/* ----------------------------------------------------------------- filters */

/** Power band ids. Upper bound inclusive, as specified. */
export type PowerRangeId = 'le10' | '10-25' | '25-50' | '50-100' | '100-250' | 'gt250';

export interface PowerRange {
  readonly id: PowerRangeId;
  readonly label: string;
  /** Exclusive lower bound (null = unbounded). */
  readonly min: number | null;
  /** Inclusive upper bound (null = unbounded). */
  readonly max: number | null;
}

/**
 * Every provider method takes this object. The local provider filters in
 * memory; the REST provider forwards it as query params so that Hive/PySpark
 * aggregate server-side and the browser never needs all 15,873 rows.
 */
export interface TransformerFilters {
  readonly locations?: readonly number[];
  readonly riskLevels?: readonly RiskLevel[];
  readonly powerRanges?: readonly PowerRangeId[];
  readonly criticality?: readonly number[];
  readonly clientTypes?: readonly string[];
  readonly installationTypes?: readonly string[];
  readonly airNetwork?: readonly number[];
  readonly selfProtection?: readonly number[];
  /** true = burned only, false = not-burned only, undefined = both. */
  readonly burned?: boolean;
  readonly burningRateMin?: number;
  readonly burningRateMax?: number;
  /** Free-text search, matched against the transformer ID. */
  readonly search?: string;
}

export type SortDirection = 'asc' | 'desc';

export type TransformerSortField =
  | 'riskScore'
  | 'id'
  | 'location'
  | 'power'
  | 'users'
  | 'eens'
  | 'burningRate'
  | 'criticality'
  | 'burned'
  | 'ddtMax'
  | 'ddtAvg'
  | 'selfProtection'
  | 'kmLt';

export interface TransformerQuery {
  readonly filters?: TransformerFilters;
  readonly sortBy?: TransformerSortField;
  readonly sortDir?: SortDirection;
  /** 1-based. */
  readonly page?: number;
  readonly pageSize?: number;
}

export interface Paged<T> {
  readonly items: readonly T[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
}

/** A transformer plus its rank, for the ranking tables. */
export interface RankedTransformer {
  readonly rank: number;
  readonly transformer: Transformer;
}

/* --------------------------------------------------------------- analytics */

export interface SummaryStats {
  readonly totalTransformers: number;
  readonly fleetTotal: number;
  readonly highRiskCount: number;
  readonly highRiskPct: number;
  readonly criticalCount: number;
  readonly burnedCount: number;
  readonly burnedRatePct: number;
  readonly avgPower: number;
  readonly medianPower: number;
  readonly totalUsers: number;
  readonly avgUsers: number;
  readonly totalEens: number;
  readonly avgEens: number;
  readonly medianEens: number;
  readonly avgBurningRate: number;
  readonly zeroBurningRatePct: number;
  readonly avgRiskScore: number;
  readonly medianRiskScore: number;
  readonly p90RiskScore: number;
  /** Same metrics over the whole loaded fleet, for "vs fleet average". */
  readonly fleet: FleetBaseline;
}

/** Unfiltered baselines so KPI cards can say "vs fleet average" honestly. */
export interface FleetBaseline {
  readonly avgPower: number;
  readonly medianPower: number;
  readonly avgUsers: number;
  readonly avgEens: number;
  readonly avgBurningRate: number;
  readonly avgRiskScore: number;
  readonly burnedRatePct: number;
  readonly highRiskPct: number;
  readonly totalUsers: number;
  readonly totalEens: number;
}

export interface RiskDistributionBucket {
  readonly level: RiskLevel;
  readonly count: number;
  readonly pct: number;
  readonly burnedCount: number;
  /** Observed burn rate inside this risk level - the honest score check. */
  readonly burnedRatePct: number;
}

export interface RiskDistribution {
  readonly total: number;
  readonly buckets: readonly RiskDistributionBucket[];
  /** Risk-score histogram, used as the "distribution" area chart. */
  readonly histogram: readonly HistogramBin[];
}

export interface HistogramBin {
  readonly binStart: number;
  readonly binEnd: number;
  readonly label: string;
  readonly count: number;
  readonly pct: number;
}

/** A group of rows (by location, client type, installation type, power band...). */
export interface SegmentStat {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly pctOfFleet: number;
  readonly highRiskCount: number;
  readonly criticalCount: number;
  readonly burnedCount: number;
  readonly burnedRatePct: number;
  readonly avgRiskScore: number;
  readonly avgPower: number;
  readonly totalUsers: number;
  readonly totalEens: number;
  /** count < 30: too small to read anything into. */
  readonly lowSample: boolean;
}

export interface SegmentStatistics {
  readonly byLocation: readonly SegmentStat[];
  readonly byClientType: readonly SegmentStat[];
  readonly byInstallationType: readonly SegmentStat[];
  /** Client Type x Installation Type, for the CSS-grid heatmap. */
  readonly crossTab: readonly CrossTabCell[];
  readonly fleetBurnedRatePct: number;
}

export interface CrossTabCell {
  readonly rowKey: string;
  readonly colKey: string;
  readonly count: number;
  readonly avgRiskScore: number;
  readonly burnedRatePct: number;
  /** count < 20: greyed out in the heatmap. */
  readonly lowSample: boolean;
}

export interface BucketStat {
  readonly label: string;
  readonly count: number;
  readonly burnedCount: number;
  readonly burnedRatePct: number;
  readonly avgRiskScore: number;
  readonly lowSample: boolean;
}

export interface FailureStatistics {
  readonly total: number;
  readonly burnedCount: number;
  readonly notBurnedCount: number;
  readonly burnedRatePct: number;
  readonly byLocation: readonly BucketStat[];
  readonly byBurningRate: readonly BucketStat[];
  readonly byCriticality: readonly BucketStat[];
  readonly byPowerRange: readonly BucketStat[];
  readonly bySelfProtection: readonly BucketStat[];
}

/** One feature's relationship with the score and with the observed outcome. */
export interface FactorCorrelation {
  readonly field: string;
  readonly label: string;
  /** Pearson r against the Analytical Risk Score. Partly by construction. */
  readonly rWithRiskScore: number;
  /** Point-biserial r against `burned` (0/1). The honest, weak signal. */
  readonly rWithBurned: number;
  readonly n: number;
  /** Observed burn rate per bucket of this feature. */
  readonly buckets: readonly BucketStat[];
  /** True when this feature is an input to the risk score. */
  readonly isScoreInput: boolean;
}

export interface ScatterPoint {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly burned: number;
  /** Jittered x for discrete variables; equals x otherwise. */
  readonly xJitter: number;
}

export interface SampledScatter {
  readonly points: readonly ScatterPoint[];
  readonly shown: number;
  readonly total: number;
  readonly capped: boolean;
  /** Least-squares fit on the sampled points, or null when undefined. */
  readonly trend: { readonly slope: number; readonly intercept: number } | null;
  readonly pearsonR: number | null;
}

export interface FactorAnalysis {
  readonly total: number;
  /** Model likelihood (x) against consequence (y) - the risk matrix. */
  readonly likelihoodVsImpact: SampledScatter;
  readonly correlations: readonly FactorCorrelation[];
  /** Per-factor scatter vs the risk score, keyed by field. */
  readonly scatters: Readonly<Record<string, SampledScatter>>;
  /** Informal in-sample ROC AUC of the score against `burned`. */
  readonly scoreAuc: number;
  readonly burnedRateByRiskLevel: readonly RiskDistributionBucket[];
}

/* ------------------------------------------------------------------ alerts */

export type AlertSeverity = 'Critical' | 'High' | 'Warning' | 'Info';

export type AlertEntityType = 'transformer' | 'segment' | 'fleet';

export interface Alert {
  readonly id: string;
  readonly severity: AlertSeverity;
  readonly title: string;
  readonly message: string;
  readonly entityType: AlertEntityType;
  readonly entityId: string;
  /** Rule that produced the alert, shown so the alert is auditable. */
  readonly rule: string;
}

/* ------------------------------------------------- simulated sensor series */

export interface SimulatedPoint {
  readonly label: string;
  readonly monthIndex: number;
  readonly oilTemperatureC: number;
  readonly loadPct: number;
  readonly dissolvedGasPpm: number;
  readonly vibrationMm: number;
  readonly healthIndex: number;
}

/**
 * Deterministically generated from the transformer ID and risk score. NOT part
 * of Dataset_Year_2020.csv, which has no timestamps and no sensor fields.
 */
export interface SimulatedSeries {
  readonly transformerId: string;
  readonly isSimulated: true;
  readonly disclaimer: string;
  readonly points: readonly SimulatedPoint[];
}

/* -------------------------------------------------------------- meta/admin */

export interface ColumnQualityProfile {
  readonly field: string;
  readonly originalHeader: string;
  readonly kind: 'numeric' | 'categorical';
  readonly nullCount: number;
  readonly count: number;
  readonly min?: number;
  readonly max?: number;
  readonly mean?: number;
  readonly median?: number;
  readonly p90?: number;
  readonly p99?: number;
  readonly zeroCount?: number;
  readonly distinctCount?: number;
  readonly categories?: readonly { readonly value: string; readonly count: number }[];
}

export interface DataQualityReport {
  readonly generatedAt: string;
  readonly sourceFile: string;
  readonly datasetYear: number;
  readonly rowCount: number;
  readonly loadedRowCount: number;
  readonly columnCount: number;
  readonly duplicateRowCount: number;
  readonly duplicateGroupRowCount: number;
  readonly kmLtSuspectCount: number;
  readonly totalNullCount: number;
  readonly sampled: boolean;
  readonly sampleSeed: number | null;
  readonly columns: readonly ColumnQualityProfile[];
  readonly notes: readonly string[];
}

export type DataMode = 'demo-local-snapshot' | 'live-backend';

export interface DatasetMetadata {
  readonly sourceFile: string;
  readonly datasetYear: number;
  readonly totalRowCount: number;
  readonly loadedRowCount: number;
  readonly columnCount: number;
  readonly generatedAt: string;
  /** When the provider last loaded the snapshot. */
  readonly loadedAt: string;
  readonly sampled: boolean;
  readonly sampleSeed: number | null;
  readonly idScheme: string;
  readonly hasTimestamps: false;
  readonly hasSensorFields: false;
  readonly dataMode: DataMode;
  readonly providerName: string;
  readonly dataSourceLabel: string;
  readonly quality: DataQualityReport;
}

export interface FilterOptions {
  readonly locations: readonly number[];
  readonly riskLevels: readonly RiskLevel[];
  readonly powerRanges: readonly PowerRange[];
  readonly criticality: readonly number[];
  readonly clientTypes: readonly string[];
  readonly installationTypes: readonly string[];
  readonly airNetwork: readonly number[];
  readonly selfProtection: readonly number[];
  readonly burningRateValues: readonly number[];
}
