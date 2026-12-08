/**
 * services/hdfsService.ts
 *
 * HDFS operations, all executed inside WSL because the NameNode RPC port is
 * loopback-bound there. The backend never speaks HDFS RPC itself.
 */

import { ENV, hdfsUri } from '@/config/env.js';
import { log } from '@/utils/logger.js';
import { hdfs } from '@/utils/wsl.js';

export interface HdfsHealth {
  readonly ok: boolean;
  readonly namenode: string;
  readonly detail: string;
  readonly safeMode: boolean | null;
}

/** Directories the pipeline expects. Created once, never deleted. */
const REQUIRED_DIRS = (): readonly string[] => [
  ENV.HDFS_BASE_PATH,
  `${ENV.HDFS_BASE_PATH}/raw`,
  ENV.HDFS_PARQUET_PATH,
  ENV.HDFS_PROCESSED_PATH,
  ENV.HDFS_ANALYTICS_PATH,
  `${ENV.HDFS_ANALYTICS_PATH}/summary`,
  `${ENV.HDFS_ANALYTICS_PATH}/risk`,
  `${ENV.HDFS_ANALYTICS_PATH}/location`,
  `${ENV.HDFS_ANALYTICS_PATH}/factors`,
  ENV.HDFS_CHECKPOINT_PATH,
];

export async function checkHdfsHealth(): Promise<HdfsHealth> {
  const listing = await hdfs(['dfs', '-ls', ENV.HDFS_BASE_PATH]);
  if (listing.code !== 0) {
    return {
      ok: false,
      namenode: ENV.HDFS_NAMENODE_URL,
      detail:
        listing.stderr.trim() ||
        `hdfs dfs -ls ${ENV.HDFS_BASE_PATH} exited ${listing.code}. Is the NameNode running?`,
      safeMode: null,
    };
  }

  // Safe mode makes writes fail with a confusing error; detect it up front.
  const safe = await hdfs(['dfsadmin', '-safemode', 'get']);
  const safeMode = safe.code === 0 ? /ON/i.test(safe.stdout) : null;

  return {
    ok: safeMode !== true,
    namenode: ENV.HDFS_NAMENODE_URL,
    detail:
      safeMode === true
        ? 'NameNode is in SAFE MODE - writes will be rejected. Run: hdfs dfsadmin -safemode leave'
        : 'HDFS reachable',
    safeMode,
  };
}

/**
 * Create the directory layout. `-p` is idempotent and never removes anything,
 * which matters because /bigdata/transformer/raw already holds the user's
 * manually-exported JSON.
 */
export async function ensureHdfsLayout(): Promise<void> {
  const dirs = REQUIRED_DIRS();
  const result = await hdfs(['dfs', '-mkdir', '-p', ...dirs]);
  if (result.code === 0) {
    log.info('HDFS', `Directory layout ensured under ${ENV.HDFS_BASE_PATH}`);
  } else {
    log.warn('HDFS', `Could not ensure layout: ${result.stderr.trim()}`);
  }
}

export interface PartitionInfo {
  readonly partition: string;
  readonly path: string;
  readonly files: number;
  readonly bytes: number;
}

/** Parquet partitions currently in HDFS, newest first. */
export async function listPartitions(): Promise<PartitionInfo[]> {
  const listing = await hdfs(['dfs', '-ls', ENV.HDFS_PARQUET_PATH]);
  if (listing.code !== 0) return [];

  const partitions: PartitionInfo[] = [];
  for (const line of listing.stdout.split(/\r?\n/)) {
    const match = /(\/\S*ingestion_date=([^/\s]+))\s*$/.exec(line);
    if (match === null) continue;
    const path = match[1] ?? '';
    const partition = match[2] ?? '';

    const files = await hdfs(['dfs', '-ls', path]);
    const parquetFiles = files.stdout
      .split(/\r?\n/)
      .filter((l) => l.includes('.parquet'));
    const bytes = parquetFiles.reduce((acc, l) => {
      const size = /^\S+\s+\S+\s+\S+\s+\S+\s+(\d+)/.exec(l);
      return acc + (size === null ? 0 : Number(size[1] ?? 0));
    }, 0);

    partitions.push({ partition, path, files: parquetFiles.length, bytes });
  }

  return partitions.sort((a, b) => b.partition.localeCompare(a.partition));
}

/** Confirm a specific partition exists and holds at least one parquet file. */
export async function verifyPartition(ingestionDate: string): Promise<{
  exists: boolean;
  path: string;
  files: number;
}> {
  const path = `${ENV.HDFS_PARQUET_PATH}/ingestion_date=${ingestionDate}`;
  const listing = await hdfs(['dfs', '-ls', path]);
  if (listing.code !== 0) return { exists: false, path: hdfsUri(path), files: 0 };
  const files = listing.stdout.split(/\r?\n/).filter((l) => l.includes('.parquet')).length;
  return { exists: files > 0, path: hdfsUri(path), files };
}

/** Read a small text file out of HDFS (used for the analytics JSON). */
export async function readHdfsText(path: string): Promise<string | null> {
  const result = await hdfs(['dfs', '-cat', path]);
  return result.code === 0 ? result.stdout : null;
}

/**
 * Read the single JSON object Spark writes per analytics dataset.
 *
 * Spark writes a directory of part files; this concatenates them with a glob
 * and returns the parsed objects.
 */
export async function readAnalyticsJson<T>(name: string): Promise<T[] | null> {
  const text = await readHdfsText(`${ENV.HDFS_ANALYTICS_PATH}/${name}/*.json`);
  if (text === null || text.trim() === '') return null;
  const rows: T[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    try {
      rows.push(JSON.parse(line) as T);
    } catch {
      // A partial read mid-write is possible; skip the broken line rather than
      // failing the whole analytics request.
    }
  }
  return rows.length > 0 ? rows : null;
}
