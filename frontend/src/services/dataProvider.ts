/**
 * services/dataProvider.ts
 *
 * The seam between the dashboard and wherever the data actually lives.
 *
 *   Frontend components (know only hooks)
 *      -> hooks (TanStack Query)
 *      -> api.ts (REST-shaped functions)
 *      -> getProvider()  [providerFactory.ts]
 *      -> TransformerDataProvider  <-- THIS FILE
 *           \- HadoopTransformerDataProvider (REST -> PySpark -> Parquet in HDFS)
 *
 * Two rules keep the seam useful:
 *
 *  1. EVERY method takes a TransformerFilters object (plus paging/sorting where
 *     relevant), so an aggregation can be pushed from the browser into
 *     Hive/PySpark one method at a time without touching anything above here.
 *
 *  2. EVERY method is async, because every one of them is a network call.
 */

import type {
  Alert,
  DatasetMetadata,
  FactorAnalysis,
  FailureStatistics,
  FilterOptions,
  Paged,
  RankedTransformer,
  RiskDistribution,
  SegmentStatistics,
  SimulatedSeries,
  SummaryStats,
  Transformer,
  TransformerDetail,
  TransformerFilters,
  TransformerQuery,
} from '@/types/transformer';

export interface TransformerDataProvider {
  /** Human-readable provider name, shown on the System Info page. */
  readonly name: string;

  /** Filtered + searched + sorted + paged rows. */
  getTransformers(q: TransformerQuery): Promise<Paged<Transformer>>;

  getTransformerById(id: string): Promise<TransformerDetail | null>;

  getSummaryStatistics(f: TransformerFilters): Promise<SummaryStats>;

  getRiskDistribution(f: TransformerFilters): Promise<RiskDistribution>;

  /** Grouped by location, client type and installation type, plus the cross tab. */
  getLocationStatistics(f: TransformerFilters): Promise<SegmentStatistics>;

  getFailureStatistics(f: TransformerFilters): Promise<FailureStatistics>;

  getFactorAnalysis(f: TransformerFilters): Promise<FactorAnalysis>;

  /** SIMULATED series only - flagged isSimulated, never presented as data. */
  getTimeSeriesData(id: string): Promise<SimulatedSeries>;

  getAlerts(f: TransformerFilters): Promise<Alert[]>;

  getFilterOptions(): Promise<FilterOptions>;

  getDatasetMetadata(): Promise<DatasetMetadata>;

  /** Top-N risk ranking for the dashboard mini-table. */
  getTopRisk(f: TransformerFilters, limit: number): Promise<readonly RankedTransformer[]>;
}

/**
 * Raised when the Hadoop path cannot serve data.
 *
 * There is deliberately no fallback: the dashboard reports the outage rather
 * than quietly showing a stale local copy, which would look live but not be.
 */
export class DataSourceUnavailableError extends Error {
  constructor(message: string, readonly hint: string) {
    super(`${message}
${hint}`);
    this.name = 'DataSourceUnavailableError';
  }
}
