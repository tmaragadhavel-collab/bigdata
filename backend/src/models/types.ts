/**
 * models/types.ts
 *
 * MongoDB document shapes and the ingestion job state machine.
 */

/** Stages an ingestion moves through, in order. */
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

/** Ordered for progress reporting. Progress is stage-based, never invented. */
export const STATUS_ORDER: readonly IngestionStatus[] = [
  'UPLOADED',
  'VALIDATING',
  'VALIDATED',
  'MONGO_IMPORTING',
  'MONGO_IMPORTED',
  'SPARK_PROCESSING',
  'HDFS_WRITING',
  'COMPLETED',
];

export function progressPercent(status: IngestionStatus): number {
  if (status === 'FAILED') return 100;
  const index = STATUS_ORDER.indexOf(status);
  if (index < 0) return 0;
  return Math.round((index / (STATUS_ORDER.length - 1)) * 100);
}

export interface RowError {
  /** 1-based row number in the source CSV, excluding the header. */
  readonly row: number;
  readonly column?: string;
  readonly value?: string;
  readonly message: string;
}

export interface IngestionReport {
  readonly totalRows: number;
  readonly successfulRows: number;
  readonly failedRows: number;
  readonly duplicateRows: number;
  readonly errors: readonly RowError[];
}

/** One document in `ingestion_jobs`. */
export interface IngestionJob {
  readonly _id: string;
  readonly ingestion_id: string;
  readonly dataset_id: string;
  readonly dataset_name: string;
  readonly description: string | null;
  status: IngestionStatus;

  total_rows: number;
  successful_rows: number;
  failed_rows: number;
  duplicate_rows: number;
  mongo_inserted: number;

  validation_status: StageStatus;
  mongo_status: StageStatus;
  spark_status: StageStatus;
  hdfs_status: StageStatus;

  hdfs_path: string | null;
  parquet_partition: string | null;
  staging_path: string | null;
  /** Row counts and analytics the Spark job reports back. */
  spark_rows_processed: number | null;
  analytics_path: string | null;

  readonly ingestion_date: string;
  readonly created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  duration_ms: number | null;

  error: string | null;
  errors: RowError[];
  /** Incremented by a retry of the same ingestion_id. */
  attempts: number;
}

/**
 * One transformer document. Canonical snake_case fields plus ingestion
 * metadata, exactly as the spec's document design requires.
 */
export interface TransformerDocument {
  readonly dataset_id: string;
  readonly ingestion_id: string;
  readonly ingestion_date: string;
  readonly uploaded_at: Date;
  /** Deterministic hash of the data fields, for duplicate detection. */
  readonly record_hash: string;
  /** 1-based source row, so an error can be traced back to the CSV. */
  readonly source_row: number;

  readonly location?: number;
  readonly power?: number;
  readonly self_protection?: number;
  readonly average_discharge_density?: number;
  readonly maximum_discharge_density?: number;
  readonly burning_rate?: number;
  readonly criticality?: number;
  readonly removable_connectors?: number;
  readonly client_type?: string;
  readonly users?: number;
  readonly eens?: number;
  readonly installation_type?: string;
  readonly air_network?: number;
  readonly circuit_queue?: number;
  readonly network_length_km?: number;
  readonly burned_transformers_2020?: number;

  /** Unmapped source columns, preserved rather than discarded. */
  readonly extra?: Record<string, string>;
}

export interface UploadResponse {
  readonly success: boolean;
  readonly ingestionId: string;
  readonly datasetName: string;
  readonly rows: number;
  readonly status: IngestionStatus;
}
