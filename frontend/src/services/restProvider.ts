/**
 * services/restProvider.ts
 *
 * The Hadoop data provider - now implemented, not a stub.
 *
 *   HDFS (Parquet, source of truth)
 *     -> PySpark writes the scored serving copy to analytics/rows
 *     -> Express GET /api/dataset/rows
 *     -> THIS PROVIDER
 *     -> hooks -> components
 *
 * WHAT THIS PROVIDER DOES AND DOES NOT COMPUTE
 *   The risk score, risk level and the likelihood/impact sub-scores are
 *   computed by PySpark and arrive already calculated - the browser does not
 *   re-derive them. What the browser still does is shape that data for the UI:
 *   filtering, sorting, paging, bucketing, correlations and the capped scatter
 *   samples, all through the same pure functions in analyticsService.ts that
 *   were unit-tested from the start.
 *
 *   Those aggregations are deliberately NOT re-implemented here. Spark also
 *   publishes aggregate files, but the dashboard needs row-level data anyway
 *   (scatter plots, the ranking table, per-transformer detail), so computing
 *   the derived views from the rows it already holds keeps one implementation
 *   rather than two that could silently disagree.
 *
 * MIGRATING AGGREGATION SERVER-SIDE
 *   Every method already takes TransformerFilters. To push a computation into
 *   Hive/Spark later, change that method to call its endpoint with
 *   filtersToQueryParams(f); nothing above this file changes.
 */

import type {
  Alert,
  DataQualityReport,
  DatasetMetadata,
  FactorAnalysis,
  FailureStatistics,
  FilterOptions,
  Paged,
  RankedTransformer,
  RiskAssessment,
  RiskDistribution,
  RiskLevel,
  SegmentStatistics,
  SimulatedSeries,
  SummaryStats,
  Transformer,
  TransformerDetail,
  TransformerFilters,
  TransformerQuery,
  TransformerRecord,
} from '@/types/transformer';
import type { TransformerDataProvider } from '@/services/dataProvider';
import {
  applyFilters,
  buildFleetDistributions,
  buildRiskReasons,
  buildSimulatedSeries,
  compareByRiskRank,
  computeAlerts,
  computeComparisons,
  computeFactorAnalysis,
  computeFailureStatistics,
  computeFilterOptions,
  computeRiskDistribution,
  computeSegmentStatistics,
  computeSummary,
  sortTransformers,
  type FleetDistributions,
} from '@/services/analyticsService';
import { riskLevelFromScore } from '@/utils/riskConfig';

/* ------------------------------------------------------------ wire format */

/** One row as the backend serves it (snake_case, straight from Spark). */
interface ScoredRow {
  ingestion_id: string;
  ingestion_date: string;
  source_row: number | null;
  location: number | null;
  power: number | null;
  self_protection: number | null;
  average_discharge_density: number | null;
  maximum_discharge_density: number | null;
  burning_rate: number | null;
  criticality: number | null;
  removable_connectors: number | null;
  client_type: string | null;
  users: number | null;
  eens: number | null;
  installation_type: string | null;
  air_network: number | null;
  circuit_queue: number | null;
  network_length_km: number | null;
  burned_transformers_2020: number | null;
  km_lt_suspect: boolean | null;
  /** Model probability for the historical 'burned during 2020' label. */
  ml_probability: number | null;
  /** The same probability on a 0-100 scale - this IS the risk score now. */
  ml_risk_score: number | null;
  ml_risk_level: string | null;
  /** Consequence index 0-1 from EENS/users/power. Measured, not predicted. */
  impact_score: number | null;
  ml_model_version: string | null;
  scored_at: string | null;
  /** True when this row was in the model's training split (in-sample fit). */
  in_training_split: boolean | null;
}

interface RowsEnvelope {
  success: boolean;
  source: string;
  fetchedAt: string;
  count: number;
  data: ScoredRow[];
  error?: string;
}

export class BackendUnavailableError extends Error {
  constructor(message: string, readonly hint: string) {
    super(message);
    this.name = 'BackendUnavailableError';
  }
}

function backendBaseUrl(): string {
  const configured = import.meta.env.VITE_BACKEND_URL;
  return (configured === undefined || configured === '' ? 'http://localhost:5000' : configured)
    .replace(/\/$/, '');
}

const num = (value: number | null | undefined): number =>
  value === null || value === undefined || !Number.isFinite(value) ? 0 : value;

const VALID_LEVELS = new Set<string>(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

/**
 * Wire row -> the app's Transformer shape.
 *
 * The score comes from Spark. The level is only re-derived when Spark did not
 * supply a recognisable one, so the thresholds in riskConfig.ts stay the single
 * definition of what LOW/MEDIUM/HIGH/CRITICAL mean.
 */
function toTransformer(row: ScoredRow, index: number): Transformer {
  const score = num(row.ml_risk_score);
  const level: RiskLevel = VALID_LEVELS.has(row.ml_risk_level ?? '')
    ? (row.ml_risk_level as RiskLevel)
    : riskLevelFromScore(score);

  const record: TransformerRecord = {
    // The dataset has no ID column, so IDs stay row-order as they always were.
    // `?? ` is not enough: legacy rows carry source_row as NaN (an all-null
    // pandas int column becomes float NaN), and NaN is neither null nor
    // undefined, so it slipped through and produced IDs like "TR-00NaN".
    id: `TR-${String(
      Number.isFinite(row.source_row) ? (row.source_row as number) : index + 1,
    ).padStart(5, '0')}`,
    rowIndex: index,
    location: num(row.location),
    power: num(row.power),
    selfProtection: num(row.self_protection),
    ddtAvg: num(row.average_discharge_density),
    ddtMax: num(row.maximum_discharge_density),
    burningRate: num(row.burning_rate),
    criticality: num(row.criticality),
    removableConnectors: num(row.removable_connectors),
    clientType: row.client_type ?? 'UNKNOWN',
    users: num(row.users),
    eens: num(row.eens),
    installationType: row.installation_type ?? 'UNKNOWN',
    airNetwork: num(row.air_network),
    circuitQueue: num(row.circuit_queue),
    kmLt: num(row.network_length_km),
    burned: num(row.burned_transformers_2020),
    kmLtSuspect: row.km_lt_suspect === true,
    // Duplicate detection happens at ingestion time against a record hash, so
    // it is not re-derived here; the ingestion report carries those counts.
    isDuplicate: false,
  };

  const risk: RiskAssessment = {
    score,
    level,
    probability: num(row.ml_probability),
    impact: num(row.impact_score),
    modelVersion: row.ml_model_version,
    inTrainingSplit: row.in_training_split,
    // The model produces a probability, not a weighted decomposition. A
    // per-feature explanation is fetched on demand from /api/ml/explain
    // rather than reconstructed here from a formula that no longer exists.
    contributions: [],
  };

  return { ...record, risk };
}

/* -------------------------------------------------------------- provider */

interface LoadedFleet {
  readonly fleet: readonly Transformer[];
  readonly byId: ReadonlyMap<string, Transformer>;
  readonly rankById: ReadonlyMap<string, number>;
  readonly distributions: FleetDistributions;
  readonly fetchedAt: string;
  readonly ingestionDates: readonly string[];
}

export class HadoopTransformerDataProvider implements TransformerDataProvider {
  public readonly name = 'HadoopTransformerDataProvider (HDFS Parquet via PySpark -> REST)';

  private loadPromise: Promise<LoadedFleet> | null = null;

  public invalidate(): void {
    this.loadPromise = null;
  }

  private load(): Promise<LoadedFleet> {
    this.loadPromise ??= this.fetchFleet();
    return this.loadPromise;
  }

  private async fetchFleet(): Promise<LoadedFleet> {
    let response: Response;
    try {
      response = await fetch(`${backendBaseUrl()}/api/dataset/rows`);
    } catch (error) {
      throw new BackendUnavailableError(
        `Cannot reach the analytics backend at ${backendBaseUrl()}.`,
        'Start it with:  cd backend && npm run dev',
      );
    }

    let body: RowsEnvelope;
    try {
      body = (await response.json()) as RowsEnvelope;
    } catch {
      throw new BackendUnavailableError(
        `The backend returned a non-JSON response (HTTP ${response.status}).`,
        'Check the backend logs.',
      );
    }

    if (!response.ok || body.success === false) {
      throw new BackendUnavailableError(
        body.error ?? `Backend returned HTTP ${response.status}.`,
        'Upload a CSV on the Dataset Upload page, or run the legacy migration, ' +
          'so Spark writes the scored dataset to HDFS.',
      );
    }

    if (body.data.length === 0) {
      throw new BackendUnavailableError(
        'The Hadoop dataset is empty.',
        'Upload a CSV so the pipeline can populate HDFS.',
      );
    }

    const scored = body.data.map(toTransformer);
    const fleet = sortTransformers(scored, 'riskScore', 'desc');

    const byId = new Map<string, Transformer>();
    const rankById = new Map<string, number>();
    fleet.forEach((t, index) => {
      // Row-order IDs can repeat once several uploads are present; keep the
      // first (highest-ranked) occurrence addressable and leave the rest in the
      // listing, rather than silently dropping rows.
      if (!byId.has(t.id)) {
        byId.set(t.id, t);
        rankById.set(t.id, index + 1);
      }
    });

    return {
      fleet,
      byId,
      rankById,
      distributions: buildFleetDistributions(fleet),
      fetchedAt: body.fetchedAt,
      ingestionDates: [...new Set(body.data.map((r) => r.ingestion_date))].sort(),
    };
  }

  /* ------------------------------------------------------------- queries */

  public async getTransformers(q: TransformerQuery): Promise<Paged<Transformer>> {
    const { fleet } = await this.load();
    const filtered = applyFilters(fleet, q.filters);
    const sorted = sortTransformers(filtered, q.sortBy ?? 'riskScore', q.sortDir ?? 'desc');

    const pageSize = Math.max(1, q.pageSize ?? 25);
    const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
    const page = Math.min(Math.max(1, q.page ?? 1), totalPages);
    const start = (page - 1) * pageSize;

    return {
      items: sorted.slice(start, start + pageSize),
      total: sorted.length,
      page,
      pageSize,
      totalPages,
    };
  }

  public async getTransformerById(id: string): Promise<TransformerDetail | null> {
    const { byId, rankById, fleet, distributions } = await this.load();
    const transformer = byId.get(id);
    if (transformer === undefined) return null;

    const rank = rankById.get(id) ?? 0;
    const comparisons = computeComparisons(transformer, distributions);
    const index = rank - 1;

    return {
      transformer,
      rank,
      fleetSize: fleet.length,
      comparisons,
      riskReasons: buildRiskReasons(transformer, comparisons, distributions),
      previousId: index > 0 ? (fleet[index - 1]?.id ?? null) : null,
      nextId: index < fleet.length - 1 ? (fleet[index + 1]?.id ?? null) : null,
    };
  }

  public async getSummaryStatistics(f: TransformerFilters): Promise<SummaryStats> {
    const { fleet } = await this.load();
    return computeSummary(applyFilters(fleet, f), fleet);
  }

  public async getRiskDistribution(f: TransformerFilters): Promise<RiskDistribution> {
    const { fleet } = await this.load();
    return computeRiskDistribution(applyFilters(fleet, f));
  }

  public async getLocationStatistics(f: TransformerFilters): Promise<SegmentStatistics> {
    const { fleet } = await this.load();
    return computeSegmentStatistics(applyFilters(fleet, f));
  }

  public async getFailureStatistics(f: TransformerFilters): Promise<FailureStatistics> {
    const { fleet } = await this.load();
    return computeFailureStatistics(applyFilters(fleet, f));
  }

  public async getFactorAnalysis(f: TransformerFilters): Promise<FactorAnalysis> {
    const { fleet } = await this.load();
    return computeFactorAnalysis(applyFilters(fleet, f));
  }

  /** SIMULATED. The dataset has no timestamps and no sensor fields. */
  public async getTimeSeriesData(id: string): Promise<SimulatedSeries> {
    const { byId } = await this.load();
    const transformer = byId.get(id);
    if (transformer === undefined) throw new Error(`Unknown transformer id: ${id}`);
    return buildSimulatedSeries(transformer);
  }

  public async getAlerts(f: TransformerFilters): Promise<Alert[]> {
    const { fleet } = await this.load();
    return computeAlerts(applyFilters(fleet, f));
  }

  public async getFilterOptions(): Promise<FilterOptions> {
    const { fleet } = await this.load();
    return computeFilterOptions(fleet);
  }

  public async getDatasetMetadata(): Promise<DatasetMetadata> {
    const { fleet, fetchedAt, ingestionDates } = await this.load();

    // The quality report belongs to the ingestion stage; what the dashboard can
    // state truthfully from the Hadoop side is counted here rather than guessed.
    const quality: DataQualityReport = {
      generatedAt: fetchedAt,
      sourceFile: 'HDFS Parquet',
      datasetYear: 2020,
      rowCount: fleet.length,
      loadedRowCount: fleet.length,
      columnCount: 16,
      duplicateRowCount: 0,
      duplicateGroupRowCount: 0,
      kmLtSuspectCount: fleet.filter((t) => t.kmLtSuspect).length,
      totalNullCount: 0,
      sampled: false,
      sampleSeed: null,
      columns: [],
      notes: [
        `Served from Parquet in HDFS across ${ingestionDates.length} ingestion ` +
          `partition(s): ${ingestionDates.join(', ')}.`,
        'Risk scores are computed by PySpark, not in the browser.',
        'Duplicate detection happens at ingestion time against a record hash; ' +
          'per-ingestion counts are on the Dataset Upload page.',
        'The dataset has no ID column. IDs are row-order within their ingestion.',
      ],
    };

    return {
      sourceFile: 'HDFS Parquet',
      datasetYear: 2020,
      totalRowCount: fleet.length,
      loadedRowCount: fleet.length,
      columnCount: 16,
      generatedAt: fetchedAt,
      loadedAt: fetchedAt,
      sampled: false,
      sampleSeed: null,
      idScheme: 'row-order within ingestion (dataset has no ID column)',
      hasTimestamps: false,
      hasSensorFields: false,
      dataMode: 'live-backend',
      providerName: this.name,
      dataSourceLabel: `HDFS Parquet · ${ingestionDates.length} partition(s)`,
      quality,
    };
  }

  public async getTopRisk(
    f: TransformerFilters,
    limit: number,
  ): Promise<readonly RankedTransformer[]> {
    const { fleet } = await this.load();
    const filtered = applyFilters(fleet, f);
    filtered.sort(compareByRiskRank);
    return filtered.slice(0, Math.max(0, limit)).map((transformer, index) => ({
      rank: index + 1,
      transformer,
    }));
  }
}

/**
 * Still exported for the backend contract documentation and the provider test.
 * Serialises TransformerFilters into the query parameters a future Hive-backed
 * endpoint will consume.
 */
export function filtersToQueryParams(f: TransformerFilters): URLSearchParams {
  const params = new URLSearchParams();
  const appendAll = (key: string, values: readonly (string | number)[] | undefined): void => {
    if (values === undefined) return;
    for (const value of values) params.append(key, String(value));
  };

  appendAll('location', f.locations);
  appendAll('riskLevel', f.riskLevels);
  appendAll('powerRange', f.powerRanges);
  appendAll('criticality', f.criticality);
  appendAll('clientType', f.clientTypes);
  appendAll('installationType', f.installationTypes);
  appendAll('airNetwork', f.airNetwork);
  appendAll('selfProtection', f.selfProtection);
  if (f.burned !== undefined) params.set('burned', f.burned ? '1' : '0');
  if (f.burningRateMin !== undefined) params.set('burningRateMin', String(f.burningRateMin));
  if (f.burningRateMax !== undefined) params.set('burningRateMax', String(f.burningRateMax));
  if (f.search !== undefined && f.search.trim() !== '') params.set('search', f.search.trim());

  return params;
}
