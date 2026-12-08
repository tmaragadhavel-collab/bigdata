/**
 * services/sparkService.ts
 *
 * Runs the PySpark stage.
 *
 * ============================ ARCHITECTURE NOTE ============================
 * The spec's reference design has Spark read MongoDB directly through the
 * MongoDB Spark Connector. That is NOT possible on this machine as configured,
 * and the difference was measured rather than guessed:
 *
 *   - mongod (Windows) listens on 127.0.0.1:27017 ONLY. A TCP probe from WSL to
 *     the Windows host IP (172.24.240.1:27017) is refused.
 *   - The NameNode RPC port is likewise bound to 127.0.0.1:9000 inside WSL, so
 *     Spark cannot run on Windows either.
 *
 * Making the connector work would mean rebinding mongod to 0.0.0.0 and opening
 * a firewall rule, i.e. exposing the database on the network. That was offered
 * and declined, so the handoff is a STAGED FILE instead:
 *
 *   Backend (Windows)  --writes-->  backend/staging/<ingestion_id>.jsonl
 *                                     |
 *                      (same bytes, seen through /mnt/c by WSL)
 *                                     v
 *   Spark (WSL)        --reads-->   file:///mnt/c/.../staging/<id>.jsonl
 *                      --writes-->  hdfs://localhost:9000/bigdata/transformer/parquet
 *
 * MongoDB remains the system of record: the staged file is exported FROM the
 * documents just inserted, filtered by ingestion_id, so Spark still processes
 * exactly one batch and incremental ingestion is preserved. Switching to the
 * real connector later is a change to this file and the Spark job's reader
 * only - nothing else in the pipeline depends on the handoff mechanism.
 * ===========================================================================
 */

import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  ENV,
  hdfsUri,
  sparkScriptWslPath,
  sparkSubmitPath,
  windowsToWslPath,
} from '@/config/env.js';
import { log } from '@/utils/logger.js';
import { runInWsl, shQuote } from '@/utils/wsl.js';
import { streamIngestion } from '@/services/mongoService.js';

export interface SparkOutcome {
  readonly ok: boolean;
  readonly rowsProcessed: number | null;
  readonly parquetPath: string | null;
  readonly analyticsPath: string | null;
  readonly partition: string | null;
  readonly error: string | null;
  readonly stdoutTail: string;
}

export class SparkUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SparkUnavailableError';
  }
}

/**
 * Export this ingestion's MongoDB documents to newline-delimited JSON.
 *
 * Streamed, not buffered: a 15,873-row batch is small but a future upload may
 * not be, and the browser must never be the limiting factor.
 */
export async function stageIngestion(ingestionId: string): Promise<{
  windowsPath: string;
  wslPath: string;
  rows: number;
}> {
  const windowsPath = join(ENV.STAGING_DIR, `${ingestionId}.jsonl`);
  await mkdir(dirname(windowsPath), { recursive: true });

  const out = createWriteStream(windowsPath, { encoding: 'utf8' });
  let rows = 0;

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const cursor = streamIngestion(ingestionId);
    cursor.on('data', (doc: Record<string, unknown>) => {
      // Dates must be ISO strings: Spark's JSON reader cannot take a BSON date.
      const plain: Record<string, unknown> = { ...doc };
      if (plain.uploaded_at instanceof Date) {
        plain.uploaded_at = plain.uploaded_at.toISOString();
      }
      if (!out.write(`${JSON.stringify(plain)}\n`)) {
        cursor.pause();
        out.once('drain', () => cursor.resume());
      }
      rows += 1;
    });
    cursor.on('error', rejectPromise);
    cursor.on('end', () => out.end(resolvePromise));
  });

  log.info('STAGING', `Staged ${rows} documents -> ${windowsPath}`, ingestionId);
  return { windowsPath, wslPath: windowsToWslPath(windowsPath), rows };
}

export async function removeStagedFile(ingestionId: string): Promise<void> {
  await rm(join(ENV.STAGING_DIR, `${ingestionId}.jsonl`), { force: true });
}

/** Verify the Spark distribution and the Python interpreter exist inside WSL. */
export async function checkSparkAvailable(): Promise<{ ok: boolean; detail: string }> {
  if (!ENV.SPARK_ENABLED) {
    return { ok: false, detail: 'SPARK_ENABLED=false - the Spark stage is disabled in .env' };
  }
  const script = [
    `test -x ${shQuote(sparkSubmitPath())} || { echo "MISSING_SPARK_SUBMIT"; exit 10; }`,
    `test -x ${shQuote(ENV.PYSPARK_PYTHON)} || { echo "MISSING_PYTHON"; exit 11; }`,
    `${shQuote(ENV.PYSPARK_PYTHON)} --version`,
  ].join('\n');

  const result = await runInWsl(script, { timeoutMs: 60_000 });
  if (result.code === 10) {
    return {
      ok: false,
      detail:
        `spark-submit not found at ${sparkSubmitPath()} inside WSL. ` +
        'Install Spark and set SPARK_HOME in backend/.env.',
    };
  }
  if (result.code === 11) {
    return {
      ok: false,
      detail:
        `PySpark-compatible Python not found at ${ENV.PYSPARK_PYTHON}. ` +
        "WSL's system Python is 3.14, which PySpark does not support; set PYSPARK_PYTHON to a 3.9-3.12 interpreter.",
    };
  }
  if (result.code !== 0) {
    return { ok: false, detail: result.stderr.trim() || `wsl exited ${result.code}` };
  }
  return { ok: true, detail: result.stdout.trim() };
}

/**
 * spark-submit the ingestion job inside WSL.
 *
 * Environment is exported inside the generated script rather than passed
 * through wsl.exe's argv, because the inherited Windows PATH contains
 * parentheses that break naive shell interpolation.
 */
export async function runIngestionJob(params: {
  ingestionId: string;
  ingestionDate: string;
  stagedWslPath: string;
  onLine?: (line: string) => void;
}): Promise<SparkOutcome> {
  const availability = await checkSparkAvailable();
  if (!availability.ok) {
    throw new SparkUnavailableError(availability.detail);
  }

  const exports = [
    `export HADOOP_HOME=${shQuote(ENV.HADOOP_HOME)}`,
    `export HADOOP_CONF_DIR=${shQuote(ENV.HADOOP_CONF_DIR)}`,
    `export SPARK_HOME=${shQuote(ENV.SPARK_HOME)}`,
    `export PYSPARK_PYTHON=${shQuote(ENV.PYSPARK_PYTHON)}`,
    `export PYSPARK_DRIVER_PYTHON=${shQuote(ENV.PYSPARK_PYTHON)}`,
    // JAVA_HOME must be a LINUX path or absent. If it is not configured we
    // unset it explicitly so spark-class falls back to `java` on the WSL PATH,
    // rather than inheriting a Windows JDK path that cannot execute in Linux.
    ENV.JAVA_HOME === ''
      ? 'unset JAVA_HOME'
      : `export JAVA_HOME=${shQuote(ENV.JAVA_HOME)}`,
  ]
    .filter((line) => line !== '')
    .join('\n');

  const args = [
    '--master', ENV.SPARK_MASTER,
    '--driver-memory', ENV.SPARK_DRIVER_MEMORY,
    '--name', `transformer-ingest-${params.ingestionId}`,
    sparkScriptWslPath('ingest_batch.py'),
    '--input', params.stagedWslPath,
    '--ingestion-id', params.ingestionId,
    '--ingestion-date', params.ingestionDate,
    '--parquet-path', hdfsUri(ENV.HDFS_PARQUET_PATH),
    '--processed-path', hdfsUri(ENV.HDFS_PROCESSED_PATH),
    '--analytics-path', hdfsUri(ENV.HDFS_ANALYTICS_PATH),
  ];

  const script = `${exports}\nexec ${shQuote(sparkSubmitPath())} ${args.map(shQuote).join(' ')}`;

  log.info('SPARK', `spark-submit starting (master=${ENV.SPARK_MASTER})`, params.ingestionId);

  const result = await runInWsl(script, {
    timeoutMs: ENV.SPARK_JOB_TIMEOUT_MS,
    ingestionId: params.ingestionId,
    onLine: (line, stream) => {
      // Spark is extremely chatty on stderr; surface only the job's own
      // RESULT/STAGE markers plus genuine errors.
      if (line.startsWith('[SPARK]') || line.startsWith('SPARK_RESULT')) {
        params.onLine?.(line);
      } else if (stream === 'stderr' && /ERROR|Exception|Caused by/.test(line)) {
        params.onLine?.(line);
      }
    },
  });

  const stdoutTail = result.stdout.split(/\r?\n/).slice(-40).join('\n');

  if (result.timedOut) {
    return {
      ok: false,
      rowsProcessed: null,
      parquetPath: null,
      analyticsPath: null,
      partition: null,
      error: `Spark job exceeded SPARK_JOB_TIMEOUT_MS (${ENV.SPARK_JOB_TIMEOUT_MS} ms) and was terminated.`,
      stdoutTail,
    };
  }

  // The job prints one machine-readable line; anything else is human logging.
  const marker = /^SPARK_RESULT (\{.*\})$/m.exec(result.stdout);
  if (result.code !== 0 || marker === null) {
    const detail =
      extractSparkError(result.stderr) ||
      extractSparkError(result.stdout) ||
      `spark-submit exited ${result.code}`;
    return {
      ok: false,
      rowsProcessed: null,
      parquetPath: null,
      analyticsPath: null,
      partition: null,
      error: detail,
      stdoutTail,
    };
  }

  try {
    const payload = JSON.parse(marker[1] ?? '{}') as {
      rows?: number;
      parquet_path?: string;
      analytics_path?: string;
      partition?: string;
      ok?: boolean;
      error?: string;
    };
    if (payload.ok === false) {
      return {
        ok: false,
        rowsProcessed: null,
        parquetPath: null,
        analyticsPath: null,
        partition: null,
        error: payload.error ?? 'Spark job reported failure',
        stdoutTail,
      };
    }
    return {
      ok: true,
      rowsProcessed: payload.rows ?? null,
      parquetPath: payload.parquet_path ?? null,
      analyticsPath: payload.analytics_path ?? null,
      partition: payload.partition ?? null,
      error: null,
      stdoutTail,
    };
  } catch (error) {
    return {
      ok: false,
      rowsProcessed: null,
      parquetPath: null,
      analyticsPath: null,
      partition: null,
      error: `Could not parse SPARK_RESULT: ${error instanceof Error ? error.message : String(error)}`,
      stdoutTail,
    };
  }
}

/**
 * Pull the most useful line out of a Spark failure.
 *
 * The fallback matters: a bare "spark-submit exited 1" tells an operator
 * nothing, and the most common failures here (a Windows path leaking into
 * WSL, a missing JDK, HDFS in safe mode) only ever appear as plain shell
 * stderr with none of the Java markers below.
 */
function extractSparkError(text: string): string {
  const patterns = [
    /Caused by: ([^\n]+)/,
    /(py4j\.protocol\.Py4JJavaError[^\n]*)/,
    /^(\w+Error: [^\n]+)/m,
    /ERROR[^\n]*?: ([^\n]+)/,
    /(ConnectException[^\n]+)/,
    // Bare shell failures from spark-submit / spark-class.
    /(spark-class: line \d+: [^\n]+)/,
    /([^\n]*No such file or directory[^\n]*)/,
    /([^\n]*Permission denied[^\n]*)/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1] !== undefined) return match[1].trim().slice(0, 500);
  }
  // Nothing recognised: hand back the tail verbatim rather than nothing.
  const tail = text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .slice(-4)
    .join(' | ')
    .trim();
  return tail.slice(0, 500);
}
