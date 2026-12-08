/**
 * services/datasetService.ts
 *
 * Serves the full scored dataset that the dashboard renders.
 *
 * WHERE THE DATA COMES FROM
 *   Parquet in HDFS is the source of truth. After every ingestion the PySpark
 *   job writes a single-partition JSON copy to
 *   hdfs://.../analytics/rows, and this module pulls that file down with
 *   `hdfs dfs -getmerge` and caches it on local disk.
 *
 * WHY NOT QUERY SPARK PER REQUEST
 *   A spark-submit costs ~20 seconds of JVM startup. Doing that on every page
 *   load would make the dashboard unusable. The cached copy is refreshed when
 *   the HDFS file is newer than the cache, or when an ingestion completes.
 *
 * WHY NOT MONGODB
 *   MongoDB holds the raw ingested documents without risk scores, and the
 *   legacy rows there still use the original CSV headers. The scored, canonical
 *   view only exists after Spark has run - so this is genuinely the Hadoop path,
 *   not a shortcut around it.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ENV } from '@/config/env.js';
import { log } from '@/utils/logger.js';
import { hdfs, runInWsl, shQuote } from '@/utils/wsl.js';
import { windowsToWslPath } from '@/config/env.js';

/** One scored transformer, exactly as Spark writes it. */
export interface ScoredRow {
  readonly ingestion_id: string;
  readonly ingestion_date: string;
  readonly source_row: number | null;
  readonly location: number | null;
  readonly power: number | null;
  readonly self_protection: number | null;
  readonly average_discharge_density: number | null;
  readonly maximum_discharge_density: number | null;
  readonly burning_rate: number | null;
  readonly criticality: number | null;
  readonly removable_connectors: number | null;
  readonly client_type: string | null;
  readonly users: number | null;
  readonly eens: number | null;
  readonly installation_type: string | null;
  readonly air_network: number | null;
  readonly circuit_queue: number | null;
  readonly network_length_km: number | null;
  readonly burned_transformers_2020: number | null;
  readonly km_lt_suspect: boolean | null;
  readonly likelihood_score: number | null;
  readonly impact_score: number | null;
  readonly risk_score: number | null;
  readonly risk_level: string | null;
}

interface CacheState {
  rows: ScoredRow[];
  /** Fingerprint of the HDFS listing, so a changed file invalidates the cache. */
  fingerprint: string;
  fetchedAt: string;
}

let cache: CacheState | null = null;
let inFlight: Promise<CacheState> | null = null;

const CACHE_FILE = 'rows.jsonl';

export function invalidateDatasetCache(): void {
  cache = null;
  log.info('ANALYTICS', 'Serving dataset cache invalidated');
}

/**
 * A cheap fingerprint of the HDFS serving directory: the listing text itself.
 * Size and modification time both change when Spark rewrites it, so this is
 * enough to detect staleness without downloading the file.
 */
async function hdfsFingerprint(): Promise<string | null> {
  const listing = await hdfs(['dfs', '-ls', `${ENV.HDFS_ANALYTICS_PATH}/rows`]);
  if (listing.code !== 0) return null;
  const relevant = listing.stdout
    .split(/\r?\n/)
    .filter((line) => line.includes('part-'))
    .join('\n');
  if (relevant.trim() === '') return null;
  return createHash('sha1').update(relevant).digest('hex');
}

/**
 * Pull the serving JSON out of HDFS into the local cache directory.
 *
 * `-getmerge` concatenates Spark's part files into one local file. It is run
 * inside WSL (the only place that can reach the NameNode) and writes straight
 * onto the Windows filesystem through /mnt/c, so Node can read it directly.
 */
async function downloadRows(): Promise<string> {
  const localDir = join(ENV.STAGING_DIR, '_dataset');
  await mkdir(localDir, { recursive: true });
  const localPath = join(localDir, CACHE_FILE);
  const wslTarget = windowsToWslPath(localPath);

  const script = [
    `rm -f ${shQuote(wslTarget)}`,
    `${shQuote(`${ENV.HADOOP_HOME}/bin/hdfs`)} dfs -getmerge ` +
      `${shQuote(`${ENV.HDFS_ANALYTICS_PATH}/rows`)} ${shQuote(wslTarget)}`,
  ].join('\n');

  const result = await runInWsl(script, { timeoutMs: 180_000 });
  if (result.code !== 0) {
    throw new Error(
      `Could not fetch the serving dataset from HDFS: ${result.stderr.trim() || `exit ${result.code}`}`,
    );
  }
  return localPath;
}

function parseRows(text: string): ScoredRow[] {
  const rows: ScoredRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    try {
      rows.push(JSON.parse(line) as ScoredRow);
    } catch {
      // A truncated final line can occur if Spark is mid-write; skip it rather
      // than failing the whole request.
    }
  }
  return rows;
}

/** Load (or reuse) the scored dataset. Concurrent callers share one fetch. */
export async function getScoredRows(): Promise<{
  rows: readonly ScoredRow[];
  fetchedAt: string;
  source: 'hdfs-parquet';
}> {
  const fingerprint = await hdfsFingerprint();

  if (fingerprint === null) {
    throw new DatasetUnavailableError(
      `No scored dataset found at ${ENV.HDFS_ANALYTICS_PATH}/rows. ` +
        'Upload a CSV, or run the legacy migration, so Spark can write it.',
    );
  }

  if (cache !== null && cache.fingerprint === fingerprint) {
    return { rows: cache.rows, fetchedAt: cache.fetchedAt, source: 'hdfs-parquet' };
  }

  inFlight ??= (async (): Promise<CacheState> => {
    const localPath = await downloadRows();
    const text = await readFile(localPath, 'utf8');
    const rows = parseRows(text);
    const bytes = (await stat(localPath)).size;
    log.info(
      'ANALYTICS',
      `Serving dataset loaded from HDFS: ${rows.length} rows (${(bytes / 1024 / 1024).toFixed(2)} MB)`,
    );
    return { rows, fingerprint, fetchedAt: new Date().toISOString() };
  })();

  try {
    cache = await inFlight;
  } finally {
    inFlight = null;
  }

  return { rows: cache.rows, fetchedAt: cache.fetchedAt, source: 'hdfs-parquet' };
}

export class DatasetUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatasetUnavailableError';
  }
}

/** Written next to the cache so the UI can show when Spark last produced it. */
export async function writeCacheMarker(): Promise<void> {
  const localDir = join(ENV.STAGING_DIR, '_dataset');
  await mkdir(localDir, { recursive: true });
  await writeFile(join(localDir, 'fetched_at.txt'), new Date().toISOString(), 'utf8');
}
