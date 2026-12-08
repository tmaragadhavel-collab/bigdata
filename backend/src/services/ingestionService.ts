/**
 * services/ingestionService.ts
 *
 * The ingestion state machine and the background worker that drives it.
 *
 * The HTTP upload returns as soon as the rows are in MongoDB; everything after
 * that (staging, Spark, HDFS, analytics) runs in a background task and is
 * observed by polling GET /api/ingestions/:id/status. No request ever waits on
 * a Spark job.
 *
 * Progress is STAGE-BASED. There is no synthetic percentage anywhere: the
 * number the UI shows is derived from the job's position in STATUS_ORDER.
 */

import { randomUUID } from 'node:crypto';

import { ENV } from '@/config/env.js';
import { log } from '@/utils/logger.js';
import {
  countByIngestionId,
  deleteByHashes,
  deleteByIngestionId,
  existingHashes,
  insertTransformerBatch,
  jobs,
} from '@/services/mongoService.js';
import {
  CsvValidationError,
  toDocuments,
  validateCsv,
  type ValidationResult,
} from '@/services/csvValidationService.js';
import {
  SparkUnavailableError,
  removeStagedFile,
  runIngestionJob,
  stageIngestion,
} from '@/services/sparkService.js';
import { ensureHdfsLayout, verifyPartition } from '@/services/hdfsService.js';
import { scoreDataset, selectedVersion } from '@/services/mlService.js';
import type { IngestionJob, IngestionStatus, StageStatus } from '@/models/types.js';

/** YYYY-MM-DD in local time - the partition key. */
export function todayPartition(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export class IngestionError extends Error {
  constructor(
    message: string,
    readonly details: readonly string[] = [],
    readonly httpStatus = 400,
  ) {
    super(message);
    this.name = 'IngestionError';
  }
}

async function patch(
  ingestionId: string,
  changes: Partial<IngestionJob>,
): Promise<void> {
  await jobs().updateOne({ ingestion_id: ingestionId }, { $set: changes });
}

async function setStatus(
  ingestionId: string,
  status: IngestionStatus,
  extra: Partial<IngestionJob> = {},
): Promise<void> {
  await patch(ingestionId, { status, ...extra });
  log.info('INGESTION', `status -> ${status}`, ingestionId);
}

export async function getJob(ingestionId: string): Promise<IngestionJob | null> {
  return jobs().findOne({ ingestion_id: ingestionId });
}

export async function listJobs(limit = 50): Promise<IngestionJob[]> {
  return jobs().find({}).sort({ created_at: -1 }).limit(limit).toArray();
}

/* ======================================================================== */
/* Phase 1 - synchronous: validate + import to MongoDB                       */
/* ======================================================================== */

export interface UploadOutcome {
  readonly job: IngestionJob;
  readonly validation: ValidationResult;
}

/**
 * Validate the CSV and import it. Runs inside the HTTP request because the
 * caller needs a truthful row count and real validation errors immediately -
 * but it stops short of Spark, which is handed to the background worker.
 */
export async function createIngestion(params: {
  buffer: Buffer;
  datasetName: string;
  description?: string;
}): Promise<UploadOutcome> {
  const ingestionId = `ing_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const datasetId = `ds_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const ingestionDate = todayPartition();
  const uploadedAt = new Date();

  log.info(
    'UPLOAD',
    `Dataset received: ${params.datasetName} (${(params.buffer.length / 1024 / 1024).toFixed(2)} MB)`,
    ingestionId,
  );

  const job: IngestionJob = {
    _id: ingestionId,
    ingestion_id: ingestionId,
    dataset_id: datasetId,
    dataset_name: params.datasetName,
    description: params.description ?? null,
    status: 'UPLOADED',
    total_rows: 0,
    successful_rows: 0,
    failed_rows: 0,
    duplicate_rows: 0,
    mongo_inserted: 0,
    validation_status: 'PENDING',
    mongo_status: 'PENDING',
    spark_status: 'PENDING',
    hdfs_status: 'PENDING',
    hdfs_path: null,
    parquet_partition: null,
    staging_path: null,
    spark_rows_processed: null,
    analytics_path: null,
    ingestion_date: ingestionDate,
    created_at: uploadedAt,
    started_at: null,
    completed_at: null,
    duration_ms: null,
    error: null,
    errors: [],
    attempts: 0,
  };
  await jobs().insertOne(job);

  /* ----------------------------------------------------------- validate */
  await setStatus(ingestionId, 'VALIDATING', { validation_status: 'RUNNING' });

  let validation: ValidationResult;
  try {
    validation = validateCsv(params.buffer);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const details = error instanceof CsvValidationError ? error.details : [];
    await setStatus(ingestionId, 'FAILED', {
      validation_status: 'FAILED',
      error: [message, ...details].join(' | '),
      completed_at: new Date(),
    });
    log.error('VALIDATION', `${message} ${details.join('; ')}`, ingestionId);
    throw new IngestionError(message, details, 422);
  }

  log.info(
    'VALIDATION',
    `${validation.totalRows} rows detected, ${validation.records.length} valid, ` +
      `${validation.errors.length} rejected, ${validation.unmappedHeaders.length} unmapped column(s)`,
    ingestionId,
  );

  await patch(ingestionId, {
    validation_status: 'COMPLETED',
    total_rows: validation.totalRows,
    failed_rows: validation.totalRows - validation.records.length,
    errors: [...validation.errors],
  });
  await setStatus(ingestionId, 'VALIDATED');

  /* ------------------------------------------------------ duplicates ---- */
  await setStatus(ingestionId, 'MONGO_IMPORTING', { mongo_status: 'RUNNING' });

  let records = validation.records;
  let duplicateCount = 0;

  if (ENV.DUPLICATE_STRATEGY !== 'ALLOW') {
    const hashes = records.map((r) => r.recordHash);
    const seen = await existingHashes(hashes);

    if (ENV.DUPLICATE_STRATEGY === 'REPLACE') {
      const colliding = [...seen];
      const removed = await deleteByHashes(colliding);
      duplicateCount = colliding.length;
      log.info('MONGODB', `REPLACE: removed ${removed} prior copies`, ingestionId);
    } else {
      // SKIP (default): drop rows already present, and also de-duplicate
      // within this file so one upload cannot insert the same row twice.
      const withinFile = new Set<string>();
      records = records.filter((record) => {
        if (seen.has(record.recordHash) || withinFile.has(record.recordHash)) {
          duplicateCount += 1;
          return false;
        }
        withinFile.add(record.recordHash);
        return true;
      });
      log.info('MONGODB', `SKIP: ${duplicateCount} duplicate row(s) skipped`, ingestionId);
    }
  }

  /* ---------------------------------------------------------- insert ---- */
  let inserted = 0;
  try {
    const documents = toDocuments(records, {
      datasetId,
      ingestionId,
      ingestionDate,
      uploadedAt,
    });
    inserted = await insertTransformerBatch(documents);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await setStatus(ingestionId, 'FAILED', {
      mongo_status: 'FAILED',
      error: `MongoDB insert failed: ${message}`,
      completed_at: new Date(),
    });
    log.error('MONGODB', message, ingestionId);
    throw new IngestionError(`MongoDB insert failed: ${message}`, [], 500);
  }

  log.info('MONGODB', `${inserted} records inserted`, ingestionId);

  await patch(ingestionId, {
    mongo_status: 'COMPLETED',
    mongo_inserted: inserted,
    successful_rows: inserted,
    duplicate_rows: duplicateCount,
  });
  await setStatus(ingestionId, 'MONGO_IMPORTED');

  const saved = await getJob(ingestionId);
  if (saved === null) throw new IngestionError('Job vanished after creation', [], 500);
  return { job: saved, validation };
}

/* ======================================================================== */
/* Phase 2 - background: stage -> Spark -> HDFS -> verify                    */
/* ======================================================================== */

/** Ingestion ids currently being processed, so a retry cannot double-run one. */
const running = new Set<string>();

export function isRunning(ingestionId: string): boolean {
  return running.has(ingestionId);
}

/**
 * Kick off the Spark half. Deliberately not awaited by the HTTP handler.
 */
export function startBackgroundProcessing(ingestionId: string): void {
  if (running.has(ingestionId)) {
    log.warn('INGESTION', 'Already processing; ignoring duplicate start', ingestionId);
    return;
  }
  running.add(ingestionId);
  void processIngestion(ingestionId).finally(() => running.delete(ingestionId));
}

async function processIngestion(ingestionId: string): Promise<void> {
  const startedAt = new Date();
  await patch(ingestionId, { started_at: startedAt });

  const job = await getJob(ingestionId);
  if (job === null) {
    log.error('INGESTION', 'Job not found', ingestionId);
    return;
  }

  const finishFailed = async (stage: 'spark' | 'hdfs', message: string): Promise<void> => {
    const completedAt = new Date();
    await patch(ingestionId, {
      status: 'FAILED',
      [stage === 'spark' ? 'spark_status' : 'hdfs_status']: 'FAILED' as StageStatus,
      error: message,
      completed_at: completedAt,
      duration_ms: completedAt.getTime() - startedAt.getTime(),
    });
    log.error(stage === 'spark' ? 'SPARK' : 'HDFS', message, ingestionId);
  };

  try {
    if (!ENV.SPARK_ENABLED) {
      await patch(ingestionId, {
        spark_status: 'SKIPPED',
        hdfs_status: 'SKIPPED',
        error: 'SPARK_ENABLED=false - rows are in MongoDB but were not written to HDFS.',
      });
      await setStatus(ingestionId, 'COMPLETED', {
        completed_at: new Date(),
        duration_ms: Date.now() - startedAt.getTime(),
      });
      return;
    }

    /* ------------------------------------------------------- stage ---- */
    const staged = await stageIngestion(ingestionId);
    await patch(ingestionId, { staging_path: staged.windowsPath });

    if (staged.rows === 0) {
      await finishFailed('spark', 'Nothing to process: 0 documents matched this ingestion_id.');
      return;
    }

    /* ------------------------------------------------------- spark ---- */
    await setStatus(ingestionId, 'SPARK_PROCESSING', { spark_status: 'RUNNING' });
    await ensureHdfsLayout();

    const outcome = await runIngestionJob({
      ingestionId,
      ingestionDate: job.ingestion_date,
      stagedWslPath: staged.wslPath,
      onLine: (line) => log.info('SPARK', line, ingestionId),
    });

    if (!outcome.ok) {
      await finishFailed('spark', outcome.error ?? 'Spark job failed');
      return;
    }

    log.info('SPARK', `${outcome.rowsProcessed ?? 0} records processed`, ingestionId);
    await patch(ingestionId, {
      spark_status: 'COMPLETED',
      spark_rows_processed: outcome.rowsProcessed,
      analytics_path: outcome.analyticsPath,
    });

    /* -------------------------------------------------------- hdfs ---- */
    await setStatus(ingestionId, 'HDFS_WRITING', { hdfs_status: 'RUNNING' });

    const partition = await verifyPartition(job.ingestion_date);
    if (!partition.exists) {
      await finishFailed(
        'hdfs',
        `Spark reported success but no parquet file is present at ${partition.path}.`,
      );
      return;
    }

    log.info('HDFS', `Completed: ${partition.path} (${partition.files} parquet file(s))`, ingestionId);

    const completedAt = new Date();
    await patch(ingestionId, {
      hdfs_status: 'COMPLETED',
      hdfs_path: partition.path,
      parquet_partition: `ingestion_date=${job.ingestion_date}`,
    });
    await setStatus(ingestionId, 'COMPLETED', {
      completed_at: completedAt,
      duration_ms: completedAt.getTime() - startedAt.getTime(),
      error: null,
    });

    // Newly ingested rows have no risk score: the formula-based scorer was
    // removed and risk now comes from the trained model. Score the dataset so
    // the dashboard includes this batch. If no model exists yet the rows simply
    // stay unscored, which the UI reports rather than hiding.
    if ((await selectedVersion()) !== null) {
      log.info('ANALYTICS', 'Re-scoring the dataset with the trained model', ingestionId);
      const scored = await scoreDataset();
      if (!scored.ok) {
        log.warn(
          'ANALYTICS',
          `Ingestion succeeded but scoring failed: ${scored.error ?? ''}`,
          ingestionId,
        );
      }
    } else {
      log.warn(
        'ANALYTICS',
        'No trained model: these rows are in HDFS but have no risk score. ' +
          'Train a model to score them.',
        ingestionId,
      );
    }

    // The staged file has served its purpose; the data lives in Mongo and HDFS.
    await removeStagedFile(ingestionId);
  } catch (error) {
    const message =
      error instanceof SparkUnavailableError
        ? `Spark is not available: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
    await finishFailed('spark', message);
  }
}

/**
 * Retry a FAILED job under the SAME ingestion_id.
 *
 * MongoDB rows are only re-imported if they are gone; a retry after a Spark
 * failure reuses the rows already inserted, so retrying can never duplicate
 * records. Parquet is written with append + partitionBy, and the Spark job
 * deletes only this ingestion's own prior output before rewriting it.
 */
export async function retryIngestion(ingestionId: string): Promise<IngestionJob> {
  const job = await getJob(ingestionId);
  if (job === null) throw new IngestionError('Unknown ingestion id', [], 404);
  if (isRunning(ingestionId)) {
    throw new IngestionError('This ingestion is already being processed', [], 409);
  }
  if (job.status === 'COMPLETED') {
    throw new IngestionError('This ingestion already completed', [], 409);
  }

  const rows = await countByIngestionId(ingestionId);
  if (rows === 0) {
    throw new IngestionError(
      'No MongoDB records remain for this ingestion id; re-upload the CSV instead.',
      [],
      409,
    );
  }

  await patch(ingestionId, {
    attempts: job.attempts + 1,
    error: null,
    spark_status: 'PENDING',
    hdfs_status: 'PENDING',
    completed_at: null,
    duration_ms: null,
  });
  await setStatus(ingestionId, 'MONGO_IMPORTED');
  log.info('INGESTION', `Retry #${job.attempts + 1} with ${rows} existing records`, ingestionId);

  startBackgroundProcessing(ingestionId);
  const updated = await getJob(ingestionId);
  return updated ?? job;
}

/** Remove a failed ingestion's MongoDB rows, so a clean re-upload is possible. */
export async function discardIngestion(ingestionId: string): Promise<number> {
  if (isRunning(ingestionId)) {
    throw new IngestionError('Cannot discard an ingestion while it is running', [], 409);
  }
  const removed = await deleteByIngestionId(ingestionId);
  await patch(ingestionId, {
    error: `Discarded: ${removed} MongoDB records removed.`,
    mongo_status: 'PENDING',
    mongo_inserted: 0,
  });
  log.info('INGESTION', `Discarded ${removed} records`, ingestionId);
  return removed;
}
