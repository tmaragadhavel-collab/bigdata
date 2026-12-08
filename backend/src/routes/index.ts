/**
 * routes/index.ts
 *
 * Every HTTP endpoint. Thin handlers: validation and orchestration live in the
 * services, so these functions only translate HTTP <-> service calls.
 *
 *   POST   /api/datasets/upload
 *   GET    /api/ingestions
 *   GET    /api/ingestions/:id
 *   GET    /api/ingestions/:id/status
 *   GET    /api/ingestions/:id/logs
 *   POST   /api/ingestions/:id/retry
 *   DELETE /api/ingestions/:id/records
 *   GET    /api/dashboard/summary
 *   GET    /api/dashboard/risk-distribution
 *   GET    /api/dashboard/location-analysis
 *   GET    /api/dashboard/factor-analysis
 *   GET    /api/dashboard/top-risk
 *   GET    /api/dashboard/failure-analysis
 *   GET    /api/transformers
 *   GET    /api/transformers/:id
 *   GET    /api/meta/dataset
 *   GET    /api/meta/partitions
 *   GET    /api/health
 */

import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { ObjectId } from 'mongodb';

import { ENV } from '@/config/env.js';
import { log } from '@/utils/logger.js';
import { wslAvailable } from '@/utils/wsl.js';
import {
  IngestionError,
  createIngestion,
  discardIngestion,
  getJob,
  isRunning,
  listJobs,
  retryIngestion,
  startBackgroundProcessing,
} from '@/services/ingestionService.js';
import { checkHdfsHealth, listPartitions } from '@/services/hdfsService.js';
import { checkSparkAvailable } from '@/services/sparkService.js';
import {
  DatasetUnavailableError,
  getScoredRows,
  invalidateDatasetCache,
} from '@/services/datasetService.js';
import {
  getDatasetMeta,
  getFactors,
  getRiskDistribution,
  getSegments,
  getSummary,
  getTopRisk,
  getTransformers,
  invalidateAnalyticsCache,
} from '@/services/analyticsService.js';
import {
  MlError,
  isTraining,
  latestJob,
  listModels,
  mlReadiness,
  modelDetail,
  getJob as getMlJob,
  predict as mlPredict,
  scoreDataset,
  selectedVersion,
  startTraining,
  trainingProgress,
  type TrainingJob,
} from '@/services/mlService.js';
import { progressPercent, type IngestionJob } from '@/models/types.js';
import { transformers } from '@/services/mongoService.js';

export const router = Router();

/* --------------------------------------------------------------- uploads */

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: ENV.MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    // Checked again after parsing; this is the cheap first gate.
    if (/\.csv$/i.test(file.originalname)) cb(null, true);
    else cb(new Error(`Only .csv files are accepted (received "${file.originalname}").`));
  },
});

router.post(
  '/datasets/upload',
  (req: Request, res: Response, next) => {
    upload.single('file')(req, res, (error: unknown) => {
      if (error instanceof multer.MulterError) {
        const message =
          error.code === 'LIMIT_FILE_SIZE'
            ? `File exceeds the ${(ENV.MAX_UPLOAD_BYTES / 1024 / 1024).toFixed(0)} MB limit.`
            : error.message;
        res.status(413).json({ success: false, error: message });
        return;
      }
      if (error instanceof Error) {
        res.status(400).json({ success: false, error: error.message });
        return;
      }
      next();
    });
  },
  async (req: Request, res: Response) => {
    const file = req.file;
    if (file === undefined) {
      res.status(400).json({
        success: false,
        error: 'No file received. Send multipart/form-data with a "file" field.',
      });
      return;
    }

    const body = req.body as { datasetName?: string; description?: string };
    const datasetName =
      body.datasetName !== undefined && body.datasetName.trim() !== ''
        ? body.datasetName.trim()
        : file.originalname;

    try {
      const { job } = await createIngestion({
        buffer: file.buffer,
        datasetName,
        ...(body.description === undefined ? {} : { description: body.description }),
      });

      // Respond immediately; Spark/HDFS continue in the background.
      res.status(202).json({
        success: true,
        ingestionId: job.ingestion_id,
        datasetName: job.dataset_name,
        rows: job.total_rows,
        inserted: job.mongo_inserted,
        duplicates: job.duplicate_rows,
        failed: job.failed_rows,
        status: job.status,
      });

      startBackgroundProcessing(job.ingestion_id);
    } catch (error) {
      if (error instanceof IngestionError) {
        res.status(error.httpStatus).json({
          success: false,
          error: error.message,
          details: error.details,
        });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      log.error('UPLOAD', message);
      res.status(500).json({ success: false, error: message });
    }
  },
);

/* ------------------------------------------------------------ ingestions */

function jobView(job: IngestionJob): Record<string, unknown> {
  return {
    ingestionId: job.ingestion_id,
    datasetId: job.dataset_id,
    datasetName: job.dataset_name,
    description: job.description,
    status: job.status,
    progress: progressPercent(job.status),
    running: isRunning(job.ingestion_id),
    stages: {
      validation: job.validation_status,
      mongodb: job.mongo_status,
      spark: job.spark_status,
      hdfs: job.hdfs_status,
    },
    report: {
      totalRows: job.total_rows,
      successfulRows: job.successful_rows,
      failedRows: job.failed_rows,
      duplicateRows: job.duplicate_rows,
      mongoInserted: job.mongo_inserted,
      sparkRowsProcessed: job.spark_rows_processed,
    },
    hdfsPath: job.hdfs_path,
    parquetPartition: job.parquet_partition,
    analyticsPath: job.analytics_path,
    ingestionDate: job.ingestion_date,
    createdAt: job.created_at,
    startedAt: job.started_at,
    completedAt: job.completed_at,
    durationMs: job.duration_ms,
    attempts: job.attempts,
    error: job.error,
    errors: job.errors.slice(0, 50),
  };
}

router.get('/ingestions', async (req: Request, res: Response) => {
  const limit = Number.parseInt(String(req.query.limit ?? '50'), 10);
  const list = await listJobs(Number.isFinite(limit) ? limit : 50);
  res.json({ success: true, data: list.map(jobView) });
});

router.get('/ingestions/:id', async (req: Request, res: Response) => {
  const job = await getJob(req.params.id ?? '');
  if (job === null) {
    res.status(404).json({ success: false, error: 'Unknown ingestion id' });
    return;
  }
  res.json({ success: true, data: jobView(job) });
});

/** Polled by the upload UI. Deliberately small and cheap. */
router.get('/ingestions/:id/status', async (req: Request, res: Response) => {
  const id = req.params.id ?? '';
  const job = await getJob(id);
  if (job === null) {
    res.status(404).json({ success: false, error: 'Unknown ingestion id' });
    return;
  }

  // Dropping the analytics cache exactly once, as the job completes, is what
  // makes the dashboard show new data without a restart.
  if (job.status === 'COMPLETED' && job.hdfs_status === 'COMPLETED') {
    invalidateAnalyticsCache();
    invalidateDatasetCache();
  }

  res.json({
    success: true,
    data: {
      ingestionId: job.ingestion_id,
      status: job.status,
      progress: progressPercent(job.status),
      running: isRunning(job.ingestion_id),
      stages: {
        validation: job.validation_status,
        mongodb: job.mongo_status,
        spark: job.spark_status,
        hdfs: job.hdfs_status,
      },
      rows: job.total_rows,
      mongoInserted: job.mongo_inserted,
      sparkRowsProcessed: job.spark_rows_processed,
      hdfsPath: job.hdfs_path,
      parquetPartition: job.parquet_partition,
      durationMs: job.duration_ms,
      error: job.error,
    },
  });
});

router.get('/ingestions/:id/logs', (req: Request, res: Response) => {
  const limit = Number.parseInt(String(req.query.limit ?? '200'), 10);
  res.json({
    success: true,
    data: log.recent(req.params.id, Number.isFinite(limit) ? limit : 200),
  });
});

router.post('/ingestions/:id/retry', async (req: Request, res: Response) => {
  try {
    const job = await retryIngestion(req.params.id ?? '');
    res.json({ success: true, data: jobView(job) });
  } catch (error) {
    const status = error instanceof IngestionError ? error.httpStatus : 500;
    res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

router.delete('/ingestions/:id/records', async (req: Request, res: Response) => {
  try {
    const removed = await discardIngestion(req.params.id ?? '');
    res.json({ success: true, data: { removed } });
  } catch (error) {
    const status = error instanceof IngestionError ? error.httpStatus : 500;
    res.status(status).json({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});

/* ------------------------------------------------------------- dashboard */

router.get('/dashboard/summary', async (_req: Request, res: Response) => {
  res.json({ success: true, ...(await getSummary()) });
});

router.get('/dashboard/risk-distribution', async (_req: Request, res: Response) => {
  res.json({ success: true, ...(await getRiskDistribution()) });
});

router.get('/dashboard/location-analysis', async (req: Request, res: Response) => {
  const raw = String(req.query.dimension ?? 'location');
  const dimension =
    raw === 'client_type' || raw === 'installation_type' ? raw : 'location';
  res.json({ success: true, dimension, ...(await getSegments(dimension)) });
});

router.get('/dashboard/factor-analysis', async (_req: Request, res: Response) => {
  res.json({ success: true, ...(await getFactors()) });
});

router.get('/dashboard/top-risk', async (req: Request, res: Response) => {
  const limit = Number.parseInt(String(req.query.limit ?? '10'), 10);
  res.json({ success: true, ...(await getTopRisk(Number.isFinite(limit) ? limit : 10)) });
});

/** Burn-rate breakdowns, assembled from the segment aggregates. */
router.get('/dashboard/failure-analysis', async (_req: Request, res: Response) => {
  const [location, clientType, installationType, summary] = await Promise.all([
    getSegments('location'),
    getSegments('client_type'),
    getSegments('installation_type'),
    getSummary(),
  ]);
  res.json({
    success: true,
    source: location.source,
    generatedAt: new Date().toISOString(),
    data: {
      fleetBurnedRatePct: summary.data.burnedRatePct,
      burnedCount: summary.data.burnedCount,
      notBurnedCount: summary.data.totalTransformers - summary.data.burnedCount,
      byLocation: location.data,
      byClientType: clientType.data,
      byInstallationType: installationType.data,
    },
  });
});

/* ---------------------------------------------------------- transformers */

router.get('/transformers', async (req: Request, res: Response) => {
  const page = Number.parseInt(String(req.query.page ?? '1'), 10);
  const pageSize = Number.parseInt(String(req.query.pageSize ?? '25'), 10);
  const result = await getTransformers({
    page: Number.isFinite(page) ? page : 1,
    pageSize: Number.isFinite(pageSize) ? pageSize : 25,
    ...(typeof req.query.ingestionId === 'string'
      ? { ingestionId: req.query.ingestionId }
      : {}),
    ...(typeof req.query.search === 'string' ? { search: req.query.search } : {}),
  });
  res.json({ success: true, ...result });
});

router.get('/transformers/:id', async (req: Request, res: Response) => {
  const id = req.params.id ?? '';
  if (!ObjectId.isValid(id)) {
    res.status(400).json({ success: false, error: 'Not a valid MongoDB ObjectId' });
    return;
  }
  const doc = await transformers().findOne({ _id: new ObjectId(id) } as never);
  if (doc === null) {
    res.status(404).json({ success: false, error: 'Transformer not found' });
    return;
  }
  res.json({ success: true, data: doc });
});

/**
 * GET /api/dataset/rows
 *
 * The full scored dataset, straight from the Parquet-derived serving copy in
 * HDFS. This is what the dashboard renders: row-level data is required for the
 * scatter plots, the ranking table and per-transformer detail, which aggregates
 * cannot provide.
 */
router.get('/dataset/rows', async (_req: Request, res: Response) => {
  try {
    const { rows, fetchedAt, source } = await getScoredRows();
    res.json({ success: true, source, fetchedAt, count: rows.length, data: rows });
  } catch (error) {
    const unavailable = error instanceof DatasetUnavailableError;
    res.status(unavailable ? 404 : 500).json({
      success: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});


/* ============================================================== ML models */

function mlJobView(job: TrainingJob): Record<string, unknown> {
  return {
    jobId: job.jobId,
    stage: job.stage,
    progress: trainingProgress(job.stage),
    running: job.stage !== 'COMPLETED' && job.stage !== 'FAILED',
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    durationMs: job.durationMs,
    version: job.version,
    selectedModel: job.selectedModel,
    rowsUsed: job.rowsUsed,
    positives: job.positives,
    testRocAuc: job.testRocAuc,
    testPrAuc: job.testPrAuc,
    error: job.error,
    logLines: job.logLines.slice(-60),
  };
}

function mlFail(res: Response, error: unknown): void {
  if (error instanceof MlError) {
    res.status(error.httpStatus).json({
      success: false,
      error: error.message,
      ...(error.hint === undefined ? {} : { hint: error.hint }),
    });
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  log.error('ANALYTICS', message);
  res.status(500).json({ success: false, error: message });
}

/** Dependency readiness + the resolved HDFS training source. */
router.get('/ml/readiness', async (_req: Request, res: Response) => {
  try {
    res.json({ success: true, data: await mlReadiness() });
  } catch (error) {
    mlFail(res, error);
  }
});

/** Starts an asynchronous training job and returns its id immediately. */
router.post('/ml/train', async (req: Request, res: Response) => {
  try {
    const body = req.body as {
      includeKmLt?: boolean;
      testSize?: number;
      seed?: number;
    };
    const job = await startTraining({
      ...(body.includeKmLt === undefined ? {} : { includeKmLt: body.includeKmLt }),
      ...(body.testSize === undefined ? {} : { testSize: body.testSize }),
      ...(body.seed === undefined ? {} : { seed: body.seed }),
    });
    res.status(202).json({ success: true, data: mlJobView(job) });
  } catch (error) {
    mlFail(res, error);
  }
});

/** Status of a specific job, or the most recent one. */
router.get('/ml/status', (req: Request, res: Response) => {
  const requested = typeof req.query.jobId === 'string' ? req.query.jobId : undefined;
  const job = requested === undefined ? latestJob() : getMlJob(requested);
  if (job === undefined) {
    res.json({
      success: true,
      data: { stage: 'NONE', running: isTraining(), message: 'No training job has run yet.' },
    });
    return;
  }
  res.json({ success: true, data: mlJobView(job) });
});

/** Stored evaluation results for a model version (default: the selected one). */
router.get('/ml/metrics', async (req: Request, res: Response) => {
  try {
    const version = typeof req.query.version === 'string' ? req.query.version : undefined;
    const detail = await modelDetail(version);
    if (detail === null) {
      res.status(404).json({
        success: false,
        error: 'No trained model is available yet.',
        hint: 'Train one with POST /api/ml/train.',
      });
      return;
    }
    res.json({ success: true, data: detail });
  } catch (error) {
    mlFail(res, error);
  }
});

/** Model version history and which one is selected. */
router.get('/ml/models', async (_req: Request, res: Response) => {
  try {
    res.json({
      success: true,
      data: { selected: await selectedVersion(), models: await listModels() },
    });
  } catch (error) {
    mlFail(res, error);
  }
});

/**
 * Re-score the whole HDFS dataset with the selected model and republish the
 * dashboard aggregates. Runs automatically after training and after an
 * ingestion; exposed here so it can be re-run on demand.
 */
router.post('/ml/score', async (req: Request, res: Response) => {
  try {
    const body = req.body as { version?: string };
    const result = await scoreDataset(body.version);
    if (!result.ok) {
      res.status(500).json({ success: false, error: result.error ?? 'Scoring failed.' });
      return;
    }
    res.json({ success: true, data: result });
  } catch (error) {
    mlFail(res, error);
  }
});

/** Predict from validated records using the selected (or requested) model. */
router.post('/ml/predict', async (req: Request, res: Response) => {
  try {
    const body = req.body as { records?: unknown[]; version?: string; threshold?: number };
    const result = await mlPredict({
      records: body.records ?? [],
      ...(body.version === undefined ? {} : { version: body.version }),
      ...(body.threshold === undefined ? {} : { threshold: body.threshold }),
    });
    if (result.ok === false) {
      res.status(400).json({ success: false, error: result.error ?? 'Prediction failed.' });
      return;
    }
    res.json({ success: true, data: result });
  } catch (error) {
    mlFail(res, error);
  }
});

/* --------------------------------------------------------------- meta/ops */

router.get('/meta/dataset', async (_req: Request, res: Response) => {
  res.json({ success: true, data: await getDatasetMeta() });
});

router.get('/meta/partitions', async (_req: Request, res: Response) => {
  res.json({ success: true, data: await listPartitions() });
});

/**
 * Health check that actually probes each dependency rather than returning a
 * static "ok". The upload UI uses it to warn before a doomed upload.
 */
router.get('/health', async (_req: Request, res: Response) => {
  const [wsl, hdfsHealth, spark] = await Promise.all([
    wslAvailable(),
    checkHdfsHealth(),
    checkSparkAvailable(),
  ]);

  let mongoOk = true;
  let mongoDetail = 'connected';
  try {
    await transformers().estimatedDocumentCount();
  } catch (error) {
    mongoOk = false;
    mongoDetail = error instanceof Error ? error.message : String(error);
  }

  const ok = mongoOk && wsl && hdfsHealth.ok && spark.ok;
  res.status(ok ? 200 : 503).json({
    success: ok,
    data: {
      mongodb: { ok: mongoOk, detail: mongoDetail, database: ENV.MONGODB_DATABASE },
      wsl: { ok: wsl, distro: ENV.WSL_DISTRO },
      hdfs: hdfsHealth,
      spark: { ok: spark.ok, detail: spark.detail, sparkHome: ENV.SPARK_HOME },
    },
  });
});
