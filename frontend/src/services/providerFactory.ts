/**
 * services/providerFactory.ts
 *
 * The single place that decides where dashboard data comes from.
 *
 * There is now exactly one source: HDFS Parquet, served through the backend.
 * The previous local-snapshot provider (a static JSON file generated from the
 * CSV and scored in the browser) has been removed along with its data files -
 * the dashboard is Hadoop-only.
 *
 * If the backend or HDFS is down, the dashboard reports that plainly instead of
 * silently falling back to a stale local copy. A fallback would be worse than an
 * error: it would show numbers that look live but are not.
 */

import type { TransformerDataProvider } from '@/services/dataProvider';
import { HadoopTransformerDataProvider } from '@/services/restProvider';

export type ProviderKind = 'hadoop';

let instance: TransformerDataProvider | null = null;

export function configuredProviderKind(): ProviderKind {
  return 'hadoop';
}

export function getProvider(): TransformerDataProvider {
  instance ??= new HadoopTransformerDataProvider();
  return instance;
}

/**
 * Drops the cached fleet so the next query re-reads it from HDFS. Backs the top
 * bar Refresh button and runs automatically after an ingestion completes.
 */
export function refreshProvider(): void {
  if (instance instanceof HadoopTransformerDataProvider) {
    instance.invalidate();
  }
}

/** Test seam: inject a fake provider. */
export function setProvider(provider: TransformerDataProvider | null): void {
  instance = provider;
}
