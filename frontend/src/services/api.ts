/**
 * services/api.ts
 *
 * REST-shaped function layer. Each function here corresponds 1:1 to an HTTP
 * endpoint (documented in the README). Today they delegate to getProvider();
 * when the Flask backend lands, the bodies become `fetch` calls and nothing
 * above this file changes.
 *
 *   GET /api/transformers?search=&sort=&page=&pageSize=&<filters>
 *   GET /api/transformers/:id
 *   GET /api/dashboard/summary?<filters>
 *   GET /api/dashboard/risk-distribution?<filters>
 *   GET /api/dashboard/failure-statistics?<filters>
 *   GET /api/dashboard/location-analysis?<filters>
 *   GET /api/dashboard/factor-analysis?<filters>
 *   GET /api/transformers/:id/timeseries   (SIMULATED)
 *   GET /api/alerts?<filters>
 *   GET /api/meta/filter-options
 *   GET /api/meta/dataset
 *
 * Components must not import providers, analyticsService or the JSON directly -
 * they use the hooks in src/hooks, which call these functions.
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
import { getProvider, refreshProvider } from '@/services/providerFactory';

const EMPTY_FILTERS: TransformerFilters = {};

/** GET /api/transformers */
export function fetchTransformers(q: TransformerQuery): Promise<Paged<Transformer>> {
  return getProvider().getTransformers(q);
}

/** GET /api/transformers/:id */
export function fetchTransformerById(id: string): Promise<TransformerDetail | null> {
  return getProvider().getTransformerById(id);
}

/** GET /api/dashboard/summary */
export function fetchSummary(f: TransformerFilters = EMPTY_FILTERS): Promise<SummaryStats> {
  return getProvider().getSummaryStatistics(f);
}

/** GET /api/dashboard/risk-distribution */
export function fetchRiskDistribution(
  f: TransformerFilters = EMPTY_FILTERS,
): Promise<RiskDistribution> {
  return getProvider().getRiskDistribution(f);
}

/** GET /api/dashboard/location-analysis */
export function fetchLocationStatistics(
  f: TransformerFilters = EMPTY_FILTERS,
): Promise<SegmentStatistics> {
  return getProvider().getLocationStatistics(f);
}

/** GET /api/dashboard/failure-statistics */
export function fetchFailureStatistics(
  f: TransformerFilters = EMPTY_FILTERS,
): Promise<FailureStatistics> {
  return getProvider().getFailureStatistics(f);
}

/** GET /api/dashboard/factor-analysis */
export function fetchFactorAnalysis(
  f: TransformerFilters = EMPTY_FILTERS,
): Promise<FactorAnalysis> {
  return getProvider().getFactorAnalysis(f);
}

/** GET /api/transformers/:id/timeseries - SIMULATED, flagged isSimulated. */
export function fetchSimulatedSeries(id: string): Promise<SimulatedSeries> {
  return getProvider().getTimeSeriesData(id);
}

/** GET /api/alerts */
export function fetchAlerts(f: TransformerFilters = EMPTY_FILTERS): Promise<Alert[]> {
  return getProvider().getAlerts(f);
}

/** GET /api/meta/filter-options */
export function fetchFilterOptions(): Promise<FilterOptions> {
  return getProvider().getFilterOptions();
}

/** GET /api/meta/dataset */
export function fetchDatasetMetadata(): Promise<DatasetMetadata> {
  return getProvider().getDatasetMetadata();
}

/** GET /api/transformers?sort=riskScore&pageSize=<limit> */
export function fetchTopRisk(
  f: TransformerFilters = EMPTY_FILTERS,
  limit = 10,
): Promise<readonly RankedTransformer[]> {
  return getProvider().getTopRisk(f, limit);
}

/**
 * Not an endpoint: drops the provider's cached snapshot so the next query
 * re-reads it. The top bar Refresh button calls this, then invalidates the
 * TanStack Query cache.
 */
export function invalidateDataSource(): void {
  refreshProvider();
}
