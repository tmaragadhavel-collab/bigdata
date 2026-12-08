/**
 * services/mlService.ts
 *
 * Training-job orchestration and inference for the ML pipeline.
 *
 *   POST /api/ml/train  ->  spark-submit ml/train_model.py  (inside WSL)
 *                       ->  reads HDFS Parquet, writes backend/models/<version>/
 *   POST /api/ml/predict ->  ml/predict.py                   (plain Python)
 *
 * Mirrors the ingestion service's conventions: the HTTP call returns a job id
 * immediately, the work happens in a background task, and progress is observed
 * by polling. Only one training job may run at a time - a second request is
 * refused rather than silently queued, because two concurrent runs would both
 * write to the models directory.
 */

import { randomUUID } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  ENV,
  mlScriptWslPath,
  modelsDirWslPath,
  sparkSubmitPath,
} from '@/config/env.js';
import { log } from '@/utils/logger.js';
import { runInWsl, shQuote } from '@/utils/wsl.js';
import { checkHdfsHealth } from '@/services/hdfsService.js';
import { getScoredRows, invalidateDatasetCache } from '@/services/datasetService.js';
import { invalidateAnalyticsCache } from '@/services/analyticsService.js';
import { checkSparkAvailable } from '@/services/sparkService.js';

export type TrainingStage =
  | 'QUEUED'
  | 'CHECKING_DEPENDENCIES'
  | 'READING_HDFS'
  | 'TRAINING'
  | 'EVALUATING'
  | 'SAVING'
  | 'COMPLETED'
  | 'FAILED';

export interface TrainingJob {
  readonly jobId: string;
  stage: TrainingStage;
  readonly createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  /** Version directory produced, once saving succeeds. */
  version: string | null;
  selectedModel: string | null;
  rowsUsed: number | null;
  positives: number | null;
  testRocAuc: number | null;
  testPrAuc: number | null;
  error: string | null;
  /** Stage-tagged lines emitted by the Python job. */
  logLines: string[];
}

/** Stage-based progress. There is no invented percentage anywhere. */
const STAGE_ORDER: readonly TrainingStage[] = [
  'QUEUED',
  'CHECKING_DEPENDENCIES',
  'READING_HDFS',
  'TRAINING',
  'EVALUATING',
  'SAVING',
  'COMPLETED',
];

export function trainingProgress(stage: TrainingStage): number {
  if (stage === 'FAILED') return 100;
  const index = STAGE_ORDER.indexOf(stage);
  return index < 0 ? 0 : Math.round((index / (STAGE_ORDER.length - 1)) * 100);
}

/** Jobs are kept in memory; the durable record is the model directory itself. */
const jobs = new Map<string, TrainingJob>();
let activeJobId: string | null = null;

export class MlError extends Error {
  constructor(message: string, readonly httpStatus = 400, readonly hint?: string) {
    super(message);
    this.name = 'MlError';
  }
}

export function getJob(jobId: string): TrainingJob | undefined {
  return jobs.get(jobId);
}

export function latestJob(): TrainingJob | undefined {
  const all = [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return all[0];
}

export function isTraining(): boolean {
  return activeJobId !== null;
}

/* ======================================================================== */
/* Training                                                                  */
/* ======================================================================== */

/**
 * Map a Python log line onto a pipeline stage, so the UI reflects what the job
 * is actually doing rather than a timer.
 */
function stageFromLine(line: string): TrainingStage | null {
  if (line.includes('training source (HDFS)')) return 'READING_HDFS';
  if (line.includes('rows used after validation')) return 'READING_HDFS';
  if (/^\[ML\] training \w+/.test(line)) return 'TRAINING';
  if (line.includes('selected ')) return 'EVALUATING';
  if (line.includes('artifacts written')) return 'SAVING';
  return null;
}

export async function startTraining(options: {
  includeKmLt?: boolean;
  testSize?: number;
  seed?: number;
}): Promise<TrainingJob> {
  if (activeJobId !== null) {
    throw new MlError(
      `A training job is already running (${activeJobId}).`,
      409,
      'Wait for it to finish, or poll GET /api/ml/status.',
    );
  }

  // Fail fast on a doomed run rather than after a two-minute JVM start.
  const [hdfs, spark] = await Promise.all([checkHdfsHealth(), checkSparkAvailable()]);
  if (!hdfs.ok) {
    throw new MlError(
      `HDFS is not available: ${hdfs.detail}`,
      503,
      'Training reads exclusively from HDFS. Start the NameNode and retry.',
    );
  }
  if (!spark.ok) {
    throw new MlError(`Spark is not available: ${spark.detail}`, 503);
  }

  const pythonCheck = await runInWsl(
    `test -x ${shQuote(ENV.ML_PYTHON)} && ${shQuote(ENV.ML_PYTHON)} -c ` +
      `'import sklearn,pandas,joblib;print(sklearn.__version__)'`,
    { timeoutMs: 60_000 },
  );
  if (pythonCheck.code !== 0) {
    throw new MlError(
      'The ML Python environment is not ready.',
      503,
      `Expected scikit-learn at ${ENV.ML_PYTHON}. Create it with: ` +
        'uv venv --python 3.11 ~/.venvs/transformer-ml && ' +
        'uv pip install --python ~/.venvs/transformer-ml/bin/python -r backend/ml/requirements.txt',
    );
  }

  const jobId = `mlj_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const job: TrainingJob = {
    jobId,
    stage: 'QUEUED',
    createdAt: new Date().toISOString(),
    startedAt: null,
    completedAt: null,
    durationMs: null,
    version: null,
    selectedModel: null,
    rowsUsed: null,
    positives: null,
    testRocAuc: null,
    testPrAuc: null,
    error: null,
    logLines: [],
  };
  jobs.set(jobId, job);
  activeJobId = jobId;

  log.info('ANALYTICS', `ML training job ${jobId} accepted`);
  void runTraining(job, options).finally(() => {
    activeJobId = null;
  });

  return job;
}

async function runTraining(
  job: TrainingJob,
  options: { includeKmLt?: boolean; testSize?: number; seed?: number },
): Promise<void> {
  const started = Date.now();
  job.startedAt = new Date().toISOString();
  job.stage = 'CHECKING_DEPENDENCIES';

  const exports = [
    `export HADOOP_HOME=${shQuote(ENV.HADOOP_HOME)}`,
    `export HADOOP_CONF_DIR=${shQuote(ENV.HADOOP_CONF_DIR)}`,
    `export SPARK_HOME=${shQuote(ENV.SPARK_HOME)}`,
    `export PYSPARK_PYTHON=${shQuote(ENV.ML_PYTHON)}`,
    `export PYSPARK_DRIVER_PYTHON=${shQuote(ENV.ML_PYTHON)}`,
    `export HDFS_NAMENODE_URL=${shQuote(ENV.HDFS_NAMENODE_URL)}`,
    `export HDFS_PARQUET_PATH=${shQuote(ENV.HDFS_PARQUET_PATH)}`,
    ENV.ML_TRAINING_SOURCE === ''
      ? ''
      : `export ML_TRAINING_SOURCE=${shQuote(ENV.ML_TRAINING_SOURCE)}`,
    // Windows JAVA_HOME cannot execute in Linux; unset unless a POSIX one is set.
    ENV.JAVA_HOME === '' ? 'unset JAVA_HOME' : `export JAVA_HOME=${shQuote(ENV.JAVA_HOME)}`,
  ]
    .filter((line) => line !== '')
    .join('\n');

  const args = [
    '--master', ENV.SPARK_MASTER,
    '--driver-memory', '3g',
    '--name', `transformer-ml-${job.jobId}`,
    mlScriptWslPath('train_model.py'),
    '--models-dir', modelsDirWslPath(),
    '--test-size', String(options.testSize ?? Number(ENV.ML_TEST_SIZE)),
    '--cv-folds', String(ENV.ML_CV_FOLDS),
    '--seed', String(options.seed ?? ENV.ML_SEED),
    '--job-id', job.jobId,
  ];
  if (options.includeKmLt === true) args.push('--include-km-lt');

  const script = `${exports}\nexec ${shQuote(sparkSubmitPath())} ${args.map(shQuote).join(' ')}`;

  const result = await runInWsl(script, {
    timeoutMs: ENV.ML_TRAIN_TIMEOUT_MS,
    onLine: (line) => {
      if (!line.startsWith('[ML]') && !line.startsWith('TRAIN_RESULT')) return;
      job.logLines.push(line);
      if (job.logLines.length > 400) job.logLines.shift();
      const stage = stageFromLine(line);
      if (stage !== null) job.stage = stage;
      log.info('ANALYTICS', line, job.jobId);
    },
  });

  const finish = (stage: TrainingStage, error: string | null): void => {
    job.stage = stage;
    job.error = error;
    job.completedAt = new Date().toISOString();
    job.durationMs = Date.now() - started;
    if (error !== null) log.error('ANALYTICS', `ML job ${job.jobId} failed: ${error}`);
    else log.info('ANALYTICS', `ML job ${job.jobId} completed in ${job.durationMs} ms`);
  };

  if (result.timedOut) {
    finish('FAILED', `Training exceeded ML_TRAIN_TIMEOUT_MS (${ENV.ML_TRAIN_TIMEOUT_MS} ms).`);
    return;
  }

  const marker = /^TRAIN_RESULT (\{.*\})$/m.exec(result.stdout);
  if (marker === null) {
    const tail = result.stderr
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '')
      .slice(-3)
      .join(' | ');
    finish('FAILED', tail || `spark-submit exited ${result.code} with no result line.`);
    return;
  }

  try {
    const payload = JSON.parse(marker[1] ?? '{}') as {
      ok?: boolean;
      error?: string;
      version?: string;
      selected_model?: string;
      rows_used?: number;
      positives?: number;
      test_roc_auc?: number;
      test_pr_auc?: number;
    };

    if (payload.ok !== true) {
      finish('FAILED', payload.error ?? 'Training reported failure without a reason.');
      return;
    }

    job.version = payload.version ?? null;
    job.selectedModel = payload.selected_model ?? null;
    job.rowsUsed = payload.rows_used ?? null;
    job.positives = payload.positives ?? null;
    job.testRocAuc = payload.test_roc_auc ?? null;
    job.testPrAuc = payload.test_pr_auc ?? null;

    // A new model is useless until the dataset is re-scored with it, so this
    // runs automatically rather than leaving the dashboard on the old scores.
    job.stage = 'SAVING';
    try {
      const scored = await scoreDataset(job.version ?? undefined);
      if (scored.ok) {
        job.logLines.push(
          `[ML] dataset re-scored with ${scored.modelVersion ?? 'the new model'}: ` +
            `${scored.rowsScored ?? 0} rows`,
        );
      } else {
        job.logLines.push(`[ML] training succeeded but scoring failed: ${scored.error ?? ''}`);
      }
    } catch (error) {
      job.logLines.push(
        `[ML] training succeeded but scoring failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    finish('COMPLETED', null);
  } catch (error) {
    finish('FAILED', `Could not parse TRAIN_RESULT: ${String(error)}`);
  }
}


/* ======================================================================== */
/* Scoring the dataset                                                       */
/* ======================================================================== */

/**
 * Applies the selected model to the whole HDFS dataset and republishes the
 * serving copy and aggregates the dashboard reads.
 *
 * This is what makes the dashboard ML-driven: the formula-based score is gone,
 * so until this has run against a trained model the dashboard has no risk
 * figures at all - and says so rather than inventing any.
 */
export async function scoreDataset(version?: string): Promise<{
  ok: boolean;
  rowsScored?: number;
  modelVersion?: string;
  levelCounts?: Record<string, number>;
  error?: string;
}> {
  if ((await selectedVersion()) === null && version === undefined) {
    throw new MlError(
      'No trained model is available, so the dataset cannot be scored.',
      409,
      'Train one first with POST /api/ml/train.',
    );
  }

  const exports = [
    `export HADOOP_HOME=${shQuote(ENV.HADOOP_HOME)}`,
    `export HADOOP_CONF_DIR=${shQuote(ENV.HADOOP_CONF_DIR)}`,
    `export SPARK_HOME=${shQuote(ENV.SPARK_HOME)}`,
    `export PYSPARK_PYTHON=${shQuote(ENV.ML_PYTHON)}`,
    `export PYSPARK_DRIVER_PYTHON=${shQuote(ENV.ML_PYTHON)}`,
    `export HDFS_NAMENODE_URL=${shQuote(ENV.HDFS_NAMENODE_URL)}`,
    `export HDFS_PARQUET_PATH=${shQuote(ENV.HDFS_PARQUET_PATH)}`,
    ENV.JAVA_HOME === '' ? 'unset JAVA_HOME' : `export JAVA_HOME=${shQuote(ENV.JAVA_HOME)}`,
  ].join('\n');

  const args = [
    '--master', ENV.SPARK_MASTER,
    '--driver-memory', '3g',
    '--name', 'transformer-ml-score',
    mlScriptWslPath('score_dataset.py'),
    '--models-dir', modelsDirWslPath(),
    '--analytics-path', `${ENV.HDFS_NAMENODE_URL}${ENV.HDFS_ANALYTICS_PATH}`,
  ];
  if (version !== undefined) args.push('--version', version);

  const script = `${exports}
exec ${shQuote(sparkSubmitPath())} ${args.map(shQuote).join(' ')}`;

  log.info('ANALYTICS', 'Scoring the HDFS dataset with the trained model');
  const result = await runInWsl(script, {
    timeoutMs: ENV.ML_TRAIN_TIMEOUT_MS,
    onLine: (line) => {
      if (line.startsWith('[SCORE]')) log.info('ANALYTICS', line);
    },
  });

  const marker = /^SCORE_RESULT (\{.*\})$/m.exec(result.stdout);
  if (marker === null) {
    const tail = result.stderr
      .split(/\r?\n/)
      .filter((l) => l.trim() !== '')
      .slice(-3)
      .join(' | ');
    return { ok: false, error: tail || `scoring exited ${result.code}` };
  }

  const payload = JSON.parse(marker[1] ?? '{}') as {
    ok?: boolean;
    error?: string;
    rows_scored?: number;
    model_version?: string;
    level_counts?: Record<string, number>;
  };

  if (payload.ok !== true) {
    return { ok: false, error: payload.error ?? 'Scoring failed.' };
  }

  // The dashboard reads a cached copy of the serving file; drop it so the new
  // scores appear without a restart.
  invalidateDatasetCache();
  invalidateAnalyticsCache();

  return {
    ok: true,
    ...(payload.rows_scored === undefined ? {} : { rowsScored: payload.rows_scored }),
    ...(payload.model_version === undefined ? {} : { modelVersion: payload.model_version }),
    ...(payload.level_counts === undefined ? {} : { levelCounts: payload.level_counts }),
  };
}

/* ======================================================================== */
/* Model registry                                                            */
/* ======================================================================== */

export interface ModelSummary {
  readonly version: string;
  readonly selected: boolean;
  readonly modelType: string | null;
  readonly createdAt: string | null;
  readonly rowsUsed: number | null;
  readonly positives: number | null;
  readonly rocAuc: number | null;
  readonly prAuc: number | null;
  readonly hdfsSource: string | null;
  readonly sizeBytes: number | null;
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

export async function selectedVersion(): Promise<string | null> {
  try {
    const value = (await readFile(join(ENV.ML_MODELS_DIR, 'SELECTED'), 'utf8')).trim();
    return value === '' ? null : value;
  } catch {
    return null;
  }
}

export async function listModels(): Promise<ModelSummary[]> {
  if (!existsSync(ENV.ML_MODELS_DIR)) return [];
  const selected = await selectedVersion();
  const entries = await readdir(ENV.ML_MODELS_DIR, { withFileTypes: true });

  const summaries: ModelSummary[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = join(ENV.ML_MODELS_DIR, entry.name);
    const metadata = await readJson<Record<string, unknown>>(join(dir, 'model_metadata.json'));
    const metrics = await readJson<Record<string, unknown>>(join(dir, 'metrics.json'));

    let sizeBytes: number | null = null;
    try {
      sizeBytes = (await stat(join(dir, 'model.joblib'))).size;
    } catch {
      sizeBytes = null;
    }

    const selectedName = (metrics?.selected_model as string | undefined) ?? null;
    const models = (metrics?.models ?? {}) as Record<string, { metrics?: Record<string, unknown> }>;
    const chosen = selectedName !== null ? models[selectedName] : undefined;

    summaries.push({
      version: entry.name,
      selected: entry.name === selected,
      modelType: selectedName,
      createdAt: (metadata?.created_at as string | undefined) ?? null,
      rowsUsed: (metadata?.rows_used as number | undefined) ?? null,
      positives:
        ((metadata?.label_distribution as { burned?: number } | undefined)?.burned) ?? null,
      rocAuc: (chosen?.metrics?.roc_auc as number | undefined) ?? null,
      prAuc: (chosen?.metrics?.pr_auc as number | undefined) ?? null,
      hdfsSource: (metadata?.hdfs_source as string | undefined) ?? null,
      sizeBytes,
    });
  }

  return summaries.sort((a, b) => b.version.localeCompare(a.version));
}

export async function modelDetail(version?: string): Promise<{
  version: string;
  metrics: unknown;
  metadata: unknown;
  featureSchema: unknown;
} | null> {
  const target = version ?? (await selectedVersion());
  if (target === null) return null;

  // Reject anything that tries to escape the models directory.
  if (!/^[A-Za-z0-9T_.-]+$/.test(target)) {
    throw new MlError(`Invalid model version '${target}'.`, 400);
  }

  const dir = join(ENV.ML_MODELS_DIR, target);
  if (!existsSync(dir)) return null;

  return {
    version: target,
    metrics: await readJson(join(dir, 'metrics.json')),
    metadata: await readJson(join(dir, 'model_metadata.json')),
    featureSchema: await readJson(join(dir, 'feature_schema.json')),
  };
}

/* ======================================================================== */
/* Inference                                                                 */
/* ======================================================================== */

export interface PredictionResponse {
  ok: boolean;
  model_version?: string;
  threshold?: number;
  count?: number;
  predictions?: {
    index: number;
    probability_burned: number;
    predicted_class: number;
    predicted_label: string;
  }[];
  input_notes?: unknown[];
  disclaimer?: string;
  error?: string;
}


/**
 * Fleet baseline for the occlusion explanation: the median of each numeric
 * feature and the most common value of each categorical one.
 *
 * Computed from the scored dataset in HDFS so "typical" means typical of this
 * fleet, not a constant invented here.
 */
async function featureBaseline(): Promise<Record<string, number | string>> {
  const { rows } = await getScoredRows();
  if (rows.length === 0) return {};

  const numericKeys = [
    'location', 'power', 'self_protection', 'average_discharge_density',
    'maximum_discharge_density', 'burning_rate', 'criticality',
    'removable_connectors', 'users', 'eens', 'circuit_queue',
  ] as const;
  const categoricalKeys = ['client_type', 'installation_type'] as const;

  const baseline: Record<string, number | string> = {};

  for (const key of numericKeys) {
    const values = rows
      .map((r) => (r as unknown as Record<string, number | null>)[key])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      .sort((a, b) => a - b);
    if (values.length > 0) baseline[key] = values[Math.floor(values.length / 2)] ?? 0;
  }

  for (const key of categoricalKeys) {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const value = (row as unknown as Record<string, string | null>)[key];
      if (typeof value === 'string') counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top !== undefined) baseline[key] = top[0];
  }

  return baseline;
}

export async function predict(payload: {
  records: unknown[];
  version?: string;
  threshold?: number;
  /** Ask the model for a per-feature occlusion explanation of each row. */
  explain?: boolean;
}): Promise<PredictionResponse> {
  if (!Array.isArray(payload.records) || payload.records.length === 0) {
    throw new MlError("'records' must be a non-empty array.", 400);
  }
  if (payload.records.length > 5000) {
    throw new MlError('At most 5000 records per request.', 413);
  }
  if ((await selectedVersion()) === null && payload.version === undefined) {
    throw new MlError(
      'No trained model is available yet.',
      409,
      'Train one first with POST /api/ml/train.',
    );
  }

  // The baseline is only needed when an explanation is requested, and it costs
  // a read of the scored dataset, so it is fetched lazily.
  const baseline = payload.explain === true ? await featureBaseline() : undefined;

  const request = JSON.stringify({
    models_dir: modelsDirWslPath(),
    records: payload.records,
    ...(payload.version === undefined ? {} : { version: payload.version }),
    ...(payload.threshold === undefined ? {} : { threshold: payload.threshold }),
    ...(payload.explain === true ? { explain: true, baseline } : {}),
  });

  // The request travels on stdin via a heredoc, so no part of it is ever
  // interpreted as shell syntax.
  const script = [
    ENV.JAVA_HOME === '' ? 'unset JAVA_HOME' : '',
    `${shQuote(ENV.ML_PYTHON)} ${shQuote(mlScriptWslPath('predict.py'))} <<'MLREQ_EOF'`,
    request,
    'MLREQ_EOF',
  ]
    .filter((line) => line !== '')
    .join('\n');

  const result = await runInWsl(script, { timeoutMs: ENV.ML_PREDICT_TIMEOUT_MS });

  if (result.timedOut) {
    throw new MlError('Prediction timed out.', 504);
  }

  const line = result.stdout.trim().split(/\r?\n/).pop() ?? '';
  try {
    return JSON.parse(line) as PredictionResponse;
  } catch {
    throw new MlError(
      `Prediction failed: ${result.stderr.trim().slice(-400) || `exit ${result.code}`}`,
      500,
    );
  }
}

/** Dependency readiness for the UI, so a doomed Train click is prevented. */
export async function mlReadiness(): Promise<{
  hdfs: { ok: boolean; detail: string; source: string };
  spark: { ok: boolean; detail: string };
  python: { ok: boolean; detail: string };
  modelsDir: string;
  hasModel: boolean;
  training: boolean;
}> {
  const [hdfs, spark] = await Promise.all([checkHdfsHealth(), checkSparkAvailable()]);
  const python = await runInWsl(
    `test -x ${shQuote(ENV.ML_PYTHON)} && ${shQuote(ENV.ML_PYTHON)} -c ` +
      `'import sklearn;print("scikit-learn " + sklearn.__version__)'`,
    { timeoutMs: 45_000 },
  );

  return {
    hdfs: {
      ok: hdfs.ok,
      detail: hdfs.detail,
      source:
        ENV.ML_TRAINING_SOURCE !== ''
          ? ENV.ML_TRAINING_SOURCE
          : `${ENV.HDFS_NAMENODE_URL}${ENV.HDFS_PARQUET_PATH}`,
    },
    spark: { ok: spark.ok, detail: spark.detail },
    python: {
      ok: python.code === 0,
      detail:
        python.code === 0
          ? python.stdout.trim()
          : `Not ready at ${ENV.ML_PYTHON}. ${python.stderr.trim().slice(0, 200)}`,
    },
    modelsDir: ENV.ML_MODELS_DIR,
    hasModel: (await selectedVersion()) !== null,
    training: isTraining(),
  };
}
