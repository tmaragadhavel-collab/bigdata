/**
 * hooks/useBackendHealth.ts
 *
 * Live status of the ingestion backend and its dependencies.
 *
 * This exists so the pipeline strip and sidebar can state what is ACTUALLY
 * running instead of a hardcoded claim. Before the backend existed, HDFS and
 * PySpark were honestly labelled "planned"; once the backend reports them
 * reachable, they are labelled "active". Neither label is ever hardcoded.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { fetchHealth, type HealthPayload } from '@/services/ingestionApi';

export function useBackendHealth(): UseQueryResult<HealthPayload> {
  return useQuery({
    queryKey: ['backend-health'],
    queryFn: fetchHealth,
    // The backend may legitimately be absent; a failure here is informational,
    // not an error the user must act on.
    retry: false,
    refetchInterval: 30_000,
    staleTime: 15_000,
  });
}

export type StageState = 'active' | 'planned' | 'down';

/**
 * Resolves each pipeline stage to what is genuinely true right now.
 * `undefined` health means the backend is unreachable, in which case only the
 * in-browser stages can be claimed.
 */
export function stageStates(health: HealthPayload | undefined): Record<string, StageState> {
  const backendUp = health !== undefined;
  return {
    csv: 'active',
    mongodb: backendUp && health.mongodb.ok ? 'active' : backendUp ? 'down' : 'planned',
    spark: backendUp && health.spark.ok ? 'active' : backendUp ? 'down' : 'planned',
    hdfs: backendUp && health.hdfs.ok ? 'active' : backendUp ? 'down' : 'planned',
    parquet: backendUp && health.hdfs.ok && health.spark.ok ? 'active' : 'planned',
    dashboard: 'active',
  };
}
