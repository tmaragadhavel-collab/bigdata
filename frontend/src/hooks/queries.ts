/**
 * hooks/queries.ts
 *
 * The ONLY way components reach data. Components never import a provider,
 * analyticsService or the JSON - they call these hooks, which call api.ts,
 * which calls getProvider().
 *
 * Query keys include the filters, so switching filters is a cache lookup and
 * every panel on a page shares one fetch.
 *
 * Phase 2 adds the filter context that feeds these; Phase 1 wires enough of
 * them to prove the whole path works end to end.
 */

import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useCallback } from 'react';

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
import {
  fetchAlerts,
  fetchDatasetMetadata,
  fetchFactorAnalysis,
  fetchFailureStatistics,
  fetchFilterOptions,
  fetchLocationStatistics,
  fetchRiskDistribution,
  fetchSimulatedSeries,
  fetchSummary,
  fetchTopRisk,
  fetchTransformerById,
  fetchTransformers,
  invalidateDataSource,
} from '@/services/api';

/** Namespaced query keys, so Refresh can invalidate everything in one call. */
export const queryKeys = {
  all: ['transformer-analytics'] as const,
  transformers: (q: TransformerQuery) => ['transformer-analytics', 'transformers', q] as const,
  transformer: (id: string) => ['transformer-analytics', 'transformer', id] as const,
  summary: (f: TransformerFilters) => ['transformer-analytics', 'summary', f] as const,
  riskDistribution: (f: TransformerFilters) =>
    ['transformer-analytics', 'risk-distribution', f] as const,
  segments: (f: TransformerFilters) => ['transformer-analytics', 'segments', f] as const,
  failures: (f: TransformerFilters) => ['transformer-analytics', 'failures', f] as const,
  factors: (f: TransformerFilters) => ['transformer-analytics', 'factors', f] as const,
  alerts: (f: TransformerFilters) => ['transformer-analytics', 'alerts', f] as const,
  topRisk: (f: TransformerFilters, limit: number) =>
    ['transformer-analytics', 'top-risk', f, limit] as const,
  simulated: (id: string) => ['transformer-analytics', 'simulated', id] as const,
  filterOptions: ['transformer-analytics', 'filter-options'] as const,
  datasetMeta: ['transformer-analytics', 'dataset-meta'] as const,
};

export function useTransformers(q: TransformerQuery): UseQueryResult<Paged<Transformer>> {
  return useQuery({ queryKey: queryKeys.transformers(q), queryFn: () => fetchTransformers(q) });
}

export function useTransformerDetail(
  id: string | undefined,
): UseQueryResult<TransformerDetail | null> {
  return useQuery({
    queryKey: queryKeys.transformer(id ?? ''),
    queryFn: () => fetchTransformerById(id ?? ''),
    enabled: id !== undefined && id !== '',
  });
}

export function useSummary(f: TransformerFilters): UseQueryResult<SummaryStats> {
  return useQuery({ queryKey: queryKeys.summary(f), queryFn: () => fetchSummary(f) });
}

export function useRiskDistribution(f: TransformerFilters): UseQueryResult<RiskDistribution> {
  return useQuery({
    queryKey: queryKeys.riskDistribution(f),
    queryFn: () => fetchRiskDistribution(f),
  });
}

export function useSegmentStatistics(f: TransformerFilters): UseQueryResult<SegmentStatistics> {
  return useQuery({
    queryKey: queryKeys.segments(f),
    queryFn: () => fetchLocationStatistics(f),
  });
}

export function useFailureStatistics(f: TransformerFilters): UseQueryResult<FailureStatistics> {
  return useQuery({
    queryKey: queryKeys.failures(f),
    queryFn: () => fetchFailureStatistics(f),
  });
}

export function useFactorAnalysis(f: TransformerFilters): UseQueryResult<FactorAnalysis> {
  return useQuery({ queryKey: queryKeys.factors(f), queryFn: () => fetchFactorAnalysis(f) });
}

export function useAlerts(f: TransformerFilters): UseQueryResult<Alert[]> {
  return useQuery({ queryKey: queryKeys.alerts(f), queryFn: () => fetchAlerts(f) });
}

export function useTopRisk(
  f: TransformerFilters,
  limit = 10,
): UseQueryResult<readonly RankedTransformer[]> {
  return useQuery({
    queryKey: queryKeys.topRisk(f, limit),
    queryFn: () => fetchTopRisk(f, limit),
  });
}

/** SIMULATED series - the consuming panel must show the SIMULATED badge. */
export function useSimulatedSeries(id: string | undefined): UseQueryResult<SimulatedSeries> {
  return useQuery({
    queryKey: queryKeys.simulated(id ?? ''),
    queryFn: () => fetchSimulatedSeries(id ?? ''),
    enabled: id !== undefined && id !== '',
  });
}

export function useFilterOptions(): UseQueryResult<FilterOptions> {
  return useQuery({
    queryKey: queryKeys.filterOptions,
    queryFn: fetchFilterOptions,
    staleTime: Number.POSITIVE_INFINITY, // distinct sets change only on re-ingest
  });
}

export function useDatasetMetadata(): UseQueryResult<DatasetMetadata> {
  return useQuery({ queryKey: queryKeys.datasetMeta, queryFn: fetchDatasetMetadata });
}

/**
 * Top bar Refresh: drop the provider's cached snapshot, then clear the query
 * cache so every panel re-queries. With the REST provider the first step is a
 * no-op and this becomes a plain re-fetch.
 */
export function useRefreshData(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(async () => {
    invalidateDataSource();
    await client.invalidateQueries({ queryKey: queryKeys.all });
  }, [client]);
}
