/**
 * services/analyticsService.ts
 *
 * The dashboard's data source abstraction.
 *
 * The frontend must not know whether numbers come from Parquet, MongoDB or a
 * local snapshot, so this module resolves a source in priority order and
 * reports which one answered:
 *
 *   1. HDFS/Parquet analytics  - written by the PySpark job after each upload.
 *      This is the intended production path.
 *   2. MongoDB aggregation     - used when Spark has not run yet (or is
 *      unavailable). The rows are already there, so the dashboard still works.
 *
 * Every response carries `source`, so the UI can state plainly where the
 * numbers came from instead of implying a cluster computed them when it did not.
 */

import { ENV } from '@/config/env.js';
import { log } from '@/utils/logger.js';
import { readAnalyticsJson } from '@/services/hdfsService.js';
import { transformers } from '@/services/mongoService.js';

export type AnalyticsSource = 'hdfs-parquet' | 'mongodb' | 'none';

export interface Sourced<T> {
  readonly source: AnalyticsSource;
  readonly generatedAt: string;
  readonly data: T;
}

/** Cache so a dashboard page load does not trigger ten `hdfs dfs -cat` calls. */
interface CacheEntry {
  readonly at: number;
  readonly value: unknown;
}
const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 10_000;

export function invalidateAnalyticsCache(): void {
  cache.clear();
  log.info('ANALYTICS', 'Cache invalidated (new ingestion completed)');
}

async function cached<T>(key: string, produce: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit !== undefined && Date.now() - hit.at < CACHE_TTL_MS) {
    return hit.value as T;
  }
  const value = await produce();
  cache.set(key, { at: Date.now(), value });
  return value;
}

/* ------------------------------------------------------------------ types */

export interface SummaryPayload {
  totalTransformers: number;
  avgPower: number;
  medianPower: number;
  totalUsers: number;
  avgUsers: number;
  totalEens: number;
  avgEens: number;
  medianEens: number;
  avgBurningRate: number;
  zeroBurningRatePct: number;
  burnedCount: number;
  burnedRatePct: number;
  avgRiskScore: number;
  medianRiskScore: number;
  p90RiskScore: number;
  highRiskCount: number;
  highRiskPct: number;
  criticalCount: number;
}

export interface RiskBucketPayload {
  level: string;
  count: number;
  pct: number;
  burnedCount: number;
  burnedRatePct: number;
}

export interface SegmentPayload {
  key: string;
  count: number;
  burnedCount: number;
  burnedRatePct: number;
  avgRiskScore: number;
  avgPower: number;
  totalUsers: number;
  totalEens: number;
  highRiskCount: number;
  criticalCount: number;
  lowSample: boolean;
}

export interface FactorPayload {
  field: string;
  rWithBurned: number | null;
  rWithRiskScore: number | null;
  n: number;
}

/* --------------------------------------------------------------- summary */

interface HdfsSummaryRow {
  total_transformers: number;
  avg_power: number | null;
  median_power: number | null;
  total_users: number | null;
  avg_users: number | null;
  total_eens: number | null;
  avg_eens: number | null;
  median_eens: number | null;
  avg_burning_rate: number | null;
  zero_burning_rate: number | null;
  burned_count: number | null;
  avg_risk_score: number | null;
  median_risk_score: number | null;
  p90_risk_score: number | null;
  high_risk_count: number | null;
  critical_count: number | null;
}

const num = (value: number | null | undefined): number =>
  value === null || value === undefined || !Number.isFinite(value) ? 0 : value;

const pct = (part: number, whole: number): number => (whole === 0 ? 0 : (part / whole) * 100);

export async function getSummary(): Promise<Sourced<SummaryPayload>> {
  return cached('summary', async () => {
    const rows = await readAnalyticsJson<HdfsSummaryRow>('summary');
    const first = rows?.[0];

    if (first !== undefined && num(first.total_transformers) > 0) {
      const total = num(first.total_transformers);
      const burned = num(first.burned_count);
      const highRisk = num(first.high_risk_count);
      return {
        source: 'hdfs-parquet' as const,
        generatedAt: new Date().toISOString(),
        data: {
          totalTransformers: total,
          avgPower: num(first.avg_power),
          medianPower: num(first.median_power),
          totalUsers: num(first.total_users),
          avgUsers: num(first.avg_users),
          totalEens: num(first.total_eens),
          avgEens: num(first.avg_eens),
          medianEens: num(first.median_eens),
          avgBurningRate: num(first.avg_burning_rate),
          zeroBurningRatePct: pct(num(first.zero_burning_rate), total),
          burnedCount: burned,
          burnedRatePct: pct(burned, total),
          avgRiskScore: num(first.avg_risk_score),
          medianRiskScore: num(first.median_risk_score),
          p90RiskScore: num(first.p90_risk_score),
          highRiskCount: highRisk,
          highRiskPct: pct(highRisk, total),
          criticalCount: num(first.critical_count),
        },
      };
    }

    return mongoSummary();
  });
}

/** Fallback: aggregate straight from MongoDB when Parquet analytics are absent. */
async function mongoSummary(): Promise<Sourced<SummaryPayload>> {
  const [agg] = await transformers()
    .aggregate<{
      total: number;
      avgPower: number;
      totalUsers: number;
      avgUsers: number;
      totalEens: number;
      avgEens: number;
      avgBurningRate: number;
      zeroBurning: number;
      burned: number;
    }>([
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          avgPower: { $avg: '$power' },
          totalUsers: { $sum: '$users' },
          avgUsers: { $avg: '$users' },
          totalEens: { $sum: '$eens' },
          avgEens: { $avg: '$eens' },
          avgBurningRate: { $avg: '$burning_rate' },
          zeroBurning: { $sum: { $cond: [{ $eq: ['$burning_rate', 0] }, 1, 0] } },
          burned: { $sum: { $ifNull: ['$burned_transformers_2020', 0] } },
        },
      },
    ])
    .toArray();

  const total = num(agg?.total);
  if (total === 0) {
    return {
      source: 'none',
      generatedAt: new Date().toISOString(),
      data: emptySummary(),
    };
  }

  // Risk scoring lives in Spark and in the frontend; the Mongo fallback does
  // not recompute it, so risk figures are reported as 0 rather than invented.
  return {
    source: 'mongodb',
    generatedAt: new Date().toISOString(),
    data: {
      totalTransformers: total,
      avgPower: num(agg?.avgPower),
      medianPower: 0,
      totalUsers: num(agg?.totalUsers),
      avgUsers: num(agg?.avgUsers),
      totalEens: num(agg?.totalEens),
      avgEens: num(agg?.avgEens),
      medianEens: 0,
      avgBurningRate: num(agg?.avgBurningRate),
      zeroBurningRatePct: pct(num(agg?.zeroBurning), total),
      burnedCount: num(agg?.burned),
      burnedRatePct: pct(num(agg?.burned), total),
      avgRiskScore: 0,
      medianRiskScore: 0,
      p90RiskScore: 0,
      highRiskCount: 0,
      highRiskPct: 0,
      criticalCount: 0,
    },
  };
}

function emptySummary(): SummaryPayload {
  return {
    totalTransformers: 0, avgPower: 0, medianPower: 0, totalUsers: 0, avgUsers: 0,
    totalEens: 0, avgEens: 0, medianEens: 0, avgBurningRate: 0, zeroBurningRatePct: 0,
    burnedCount: 0, burnedRatePct: 0, avgRiskScore: 0, medianRiskScore: 0,
    p90RiskScore: 0, highRiskCount: 0, highRiskPct: 0, criticalCount: 0,
  };
}

/* ---------------------------------------------------------- distributions */

interface HdfsRiskRow {
  risk_level: string;
  count: number;
  pct: number | null;
  burned_count: number | null;
  burned_rate_pct: number | null;
}

export async function getRiskDistribution(): Promise<Sourced<RiskBucketPayload[]>> {
  return cached('risk', async () => {
    const rows = await readAnalyticsJson<HdfsRiskRow>('risk');
    if (rows === null) {
      return { source: 'none' as const, generatedAt: new Date().toISOString(), data: [] };
    }
    const order = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
    const data = rows
      .map((r) => ({
        level: r.risk_level,
        count: num(r.count),
        pct: num(r.pct),
        burnedCount: num(r.burned_count),
        burnedRatePct: num(r.burned_rate_pct),
      }))
      .sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
    return { source: 'hdfs-parquet' as const, generatedAt: new Date().toISOString(), data };
  });
}

interface HdfsSegmentRow {
  location?: number;
  client_type?: string;
  installation_type?: string;
  count: number;
  burned_count: number | null;
  burned_rate_pct: number | null;
  avg_risk_score: number | null;
  avg_power: number | null;
  total_users: number | null;
  total_eens: number | null;
  high_risk_count: number | null;
  critical_count: number | null;
}

export type SegmentDimension = 'location' | 'client_type' | 'installation_type';

export async function getSegments(
  dimension: SegmentDimension,
): Promise<Sourced<SegmentPayload[]>> {
  return cached(`segments:${dimension}`, async () => {
    const rows = await readAnalyticsJson<HdfsSegmentRow>(`location/${dimension}`);
    if (rows === null) {
      return { source: 'none' as const, generatedAt: new Date().toISOString(), data: [] };
    }
    const data = rows
      .map((r) => {
        const key =
          dimension === 'location'
            ? `Location ${r.location ?? 0}`
            : String(r[dimension] ?? 'Unknown');
        const count = num(r.count);
        return {
          key,
          count,
          burnedCount: num(r.burned_count),
          burnedRatePct: num(r.burned_rate_pct),
          avgRiskScore: num(r.avg_risk_score),
          avgPower: num(r.avg_power),
          totalUsers: num(r.total_users),
          totalEens: num(r.total_eens),
          highRiskCount: num(r.high_risk_count),
          criticalCount: num(r.critical_count),
          lowSample: count > 0 && count < 30,
        };
      })
      .sort((a, b) => b.count - a.count);
    return { source: 'hdfs-parquet' as const, generatedAt: new Date().toISOString(), data };
  });
}

interface HdfsFactorRow {
  field: string;
  r_with_burned: number | null;
  r_with_risk_score: number | null;
  n: number;
}

export async function getFactors(): Promise<Sourced<FactorPayload[]>> {
  return cached('factors', async () => {
    const rows = await readAnalyticsJson<HdfsFactorRow>('factors');
    if (rows === null) {
      return { source: 'none' as const, generatedAt: new Date().toISOString(), data: [] };
    }
    const data = rows.map((r) => ({
      field: r.field,
      rWithBurned: r.r_with_burned,
      rWithRiskScore: r.r_with_risk_score,
      n: num(r.n),
    }));
    return { source: 'hdfs-parquet' as const, generatedAt: new Date().toISOString(), data };
  });
}

interface HdfsTopRiskRow {
  ingestion_id: string;
  risk_score: number;
  risk_level: string;
  power: number | null;
  users: number | null;
  eens: number | null;
  burning_rate: number | null;
  criticality: number | null;
  location: number | null;
  burned_transformers_2020: number | null;
}

export async function getTopRisk(limit = 10): Promise<Sourced<HdfsTopRiskRow[]>> {
  return cached(`top:${limit}`, async () => {
    const rows = await readAnalyticsJson<HdfsTopRiskRow>('top_risk');
    if (rows === null) {
      return { source: 'none' as const, generatedAt: new Date().toISOString(), data: [] };
    }
    const data = [...rows].sort((a, b) => b.risk_score - a.risk_score).slice(0, limit);
    return { source: 'hdfs-parquet' as const, generatedAt: new Date().toISOString(), data };
  });
}

/* --------------------------------------------------------------- records */

export interface TransformerQueryParams {
  readonly page: number;
  readonly pageSize: number;
  readonly ingestionId?: string;
  readonly riskLevel?: string;
  readonly search?: string;
}

/**
 * Paged records. Served from MongoDB rather than Parquet: row-level lookups
 * are exactly what a document store is good at, while Parquet is the columnar
 * analytics layer. Both describe the same ingested data.
 */
export async function getTransformers(params: TransformerQueryParams): Promise<{
  items: unknown[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  source: AnalyticsSource;
}> {
  const filter: Record<string, unknown> = {};
  if (params.ingestionId !== undefined) filter.ingestion_id = params.ingestionId;
  if (params.search !== undefined && params.search.trim() !== '') {
    const escaped = params.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { client_type: { $regex: escaped, $options: 'i' } },
      { installation_type: { $regex: escaped, $options: 'i' } },
    ];
  }

  const pageSize = Math.min(Math.max(1, params.pageSize), 500);
  const total = await transformers().countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, params.page), totalPages);

  const items = await transformers()
    .find(filter)
    .sort({ uploaded_at: -1, source_row: 1 })
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .toArray();

  return { items, total, page, pageSize, totalPages, source: 'mongodb' };
}

export async function getDatasetMeta(): Promise<{
  mongoCount: number;
  collection: string;
  database: string;
  parquetPath: string;
  namenode: string;
}> {
  return {
    mongoCount: await transformers().estimatedDocumentCount(),
    collection: ENV.MONGODB_COLLECTION,
    database: ENV.MONGODB_DATABASE,
    parquetPath: ENV.HDFS_PARQUET_PATH,
    namenode: ENV.HDFS_NAMENODE_URL,
  };
}
