/**
 * services/ingestionApi.ts
 *
 * Frontend client for the ingestion backend. Thin: it only shapes HTTP calls,
 * so the upload UI never knows that MongoDB, Spark or HDFS exist.
 *
 * The backend base URL comes from VITE_BACKEND_URL. No MongoDB URI, HDFS
 * address or Spark configuration ever reaches the browser.
 */

export type IngestionStatus =
  | 'UPLOADED'
  | 'VALIDATING'
  | 'VALIDATED'
  | 'MONGO_IMPORTING'
  | 'MONGO_IMPORTED'
  | 'SPARK_PROCESSING'
  | 'HDFS_WRITING'
  | 'COMPLETED'
  | 'FAILED';

export type StageStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED';

export interface IngestionStages {
  readonly validation: StageStatus;
  readonly mongodb: StageStatus;
  readonly spark: StageStatus;
  readonly hdfs: StageStatus;
}

export interface IngestionStatusPayload {
  readonly ingestionId: string;
  readonly status: IngestionStatus;
  /** Stage-based, derived from position in the pipeline. Never a fake ramp. */
  readonly progress: number;
  readonly running: boolean;
  readonly stages: IngestionStages;
  readonly rows: number;
  readonly mongoInserted: number;
  readonly sparkRowsProcessed: number | null;
  readonly hdfsPath: string | null;
  readonly parquetPartition: string | null;
  readonly durationMs: number | null;
  readonly error: string | null;
}

export interface UploadAccepted {
  readonly success: true;
  readonly ingestionId: string;
  readonly datasetName: string;
  readonly rows: number;
  readonly inserted: number;
  readonly duplicates: number;
  readonly failed: number;
  readonly status: IngestionStatus;
}

export interface RowErrorPayload {
  readonly row: number;
  readonly column?: string;
  readonly value?: string;
  readonly message: string;
}

export interface IngestionJobPayload extends IngestionStatusPayload {
  readonly datasetName: string;
  readonly datasetId: string;
  readonly description: string | null;
  readonly ingestionDate: string;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly attempts: number;
  readonly analyticsPath: string | null;
  readonly report: {
    readonly totalRows: number;
    readonly successfulRows: number;
    readonly failedRows: number;
    readonly duplicateRows: number;
    readonly mongoInserted: number;
    readonly sparkRowsProcessed: number | null;
  };
  readonly errors: readonly RowErrorPayload[];
}

export interface HealthPayload {
  readonly mongodb: { ok: boolean; detail: string; database: string };
  readonly wsl: { ok: boolean; distro: string };
  readonly hdfs: { ok: boolean; namenode: string; detail: string; safeMode: boolean | null };
  readonly spark: { ok: boolean; detail: string; sparkHome: string };
}

export interface PartitionPayload {
  readonly partition: string;
  readonly path: string;
  readonly files: number;
  readonly bytes: number;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly details: readonly string[] = [],
    readonly status = 0,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function backendBaseUrl(): string {
  const configured = import.meta.env.VITE_BACKEND_URL;
  return (configured === undefined || configured === '' ? 'http://localhost:5000' : configured)
    .replace(/\/$/, '');
}

interface Envelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  details?: string[];
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${backendBaseUrl()}/api${path}`, init);
  } catch (error) {
    throw new ApiError(
      `Cannot reach the ingestion backend at ${backendBaseUrl()}. Is it running? ` +
        '(cd backend && npm run dev)',
      [error instanceof Error ? error.message : String(error)],
    );
  }

  let body: Envelope<T>;
  try {
    body = (await response.json()) as Envelope<T>;
  } catch {
    throw new ApiError(`Backend returned a non-JSON response (HTTP ${response.status}).`, [], response.status);
  }

  if (!response.ok || body.success === false) {
    throw new ApiError(body.error ?? `HTTP ${response.status}`, body.details ?? [], response.status);
  }
  // Dashboard endpoints return {success, source, data}; ingestion endpoints
  // return {success, data}. Either way the payload is `data` when present.
  return body.data ?? (body as unknown as T);
}

/** POST /api/datasets/upload - returns as soon as MongoDB has the rows. */
export async function uploadDataset(
  file: File,
  meta: { datasetName?: string; description?: string } = {},
): Promise<UploadAccepted> {
  const form = new FormData();
  form.append('file', file);
  if (meta.datasetName !== undefined && meta.datasetName !== '') {
    form.append('datasetName', meta.datasetName);
  }
  if (meta.description !== undefined && meta.description !== '') {
    form.append('description', meta.description);
  }
  return request<UploadAccepted>('/datasets/upload', { method: 'POST', body: form });
}

export function fetchIngestionStatus(id: string): Promise<IngestionStatusPayload> {
  return request<IngestionStatusPayload>(`/ingestions/${encodeURIComponent(id)}/status`);
}

export function fetchIngestion(id: string): Promise<IngestionJobPayload> {
  return request<IngestionJobPayload>(`/ingestions/${encodeURIComponent(id)}`);
}

export function fetchIngestions(limit = 25): Promise<IngestionJobPayload[]> {
  return request<IngestionJobPayload[]>(`/ingestions?limit=${limit}`);
}

export function retryIngestion(id: string): Promise<IngestionJobPayload> {
  return request<IngestionJobPayload>(`/ingestions/${encodeURIComponent(id)}/retry`, {
    method: 'POST',
  });
}

export function fetchHealth(): Promise<HealthPayload> {
  return request<HealthPayload>('/health');
}

export function fetchPartitions(): Promise<PartitionPayload[]> {
  return request<PartitionPayload[]>('/meta/partitions');
}

/** Human label for each pipeline stage, used by the progress UI. */
export const STAGE_LABELS: Readonly<Record<IngestionStatus, string>> = {
  UPLOADED: 'Uploading',
  VALIDATING: 'Validating CSV',
  VALIDATED: 'Validated',
  MONGO_IMPORTING: 'Importing to MongoDB',
  MONGO_IMPORTED: 'Imported to MongoDB',
  SPARK_PROCESSING: 'Processing with PySpark',
  HDFS_WRITING: 'Writing Parquet to HDFS',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
};
