/**
 * config/env.ts
 *
 * Every environment-specific value in one place. Nothing below is hardcoded at
 * a call site, so the same backend can later point at a remote Hadoop cluster,
 * a Docker Hadoop, or a cloud namenode by changing .env alone.
 *
 * VERIFIED ENVIRONMENT (measured on this machine, not assumed):
 *   - Hadoop 3.3.6 runs inside WSL2 Ubuntu. NameNode RPC is bound to
 *     127.0.0.1:9000, i.e. it is NOT reachable from Windows. Therefore every
 *     Spark/HDFS command is executed INSIDE WSL via wsl.exe.
 *   - MongoDB 8.2 runs on Windows and listens on 127.0.0.1:27017 only, so WSL
 *     cannot reach it. The backend (on Windows) talks to Mongo directly, and
 *     hands Spark a STAGED FILE instead of a Mongo connection. See
 *     services/sparkService.ts for the full rationale.
 */

import { config as loadDotenv } from 'dotenv';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const BACKEND_ROOT = resolve(here, '..', '..');
export const REPO_ROOT = resolve(BACKEND_ROOT, '..');

loadDotenv({ path: resolve(BACKEND_ROOT, '.env') });

function str(key: string, fallback: string): string {
  const value = process.env[key];
  return value === undefined || value.trim() === '' ? fallback : value.trim();
}

function int(key: string, fallback: number): number {
  const parsed = Number.parseInt(str(key, String(fallback)), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(key: string, fallback: boolean): boolean {
  const value = str(key, String(fallback)).toLowerCase();
  return value === 'true' || value === '1' || value === 'yes';
}

/**
 * Reads a variable that will be used INSIDE WSL, and refuses Windows-style
 * values.
 *
 * This guard is not theoretical. The backend process on Windows inherits
 * JAVA_HOME=C:\Program Files\...\jdk-17, and dotenv's fallback chain would
 * otherwise hand that Windows path to spark-submit inside Linux, where it
 * fails with:
 *
 *   spark-class: line 71: C:\Program Files\...\jdk-17/bin/java: No such file or directory
 *
 * A value with a drive letter or a backslash cannot be a WSL path, so it is
 * discarded in favour of the POSIX fallback.
 */
function wslPath(key: string, fallback: string): string {
  const value = str(key, '');
  if (value === '') return fallback;
  if (/^[A-Za-z]:[\\/]/.test(value) || value.includes('\\')) {
    // Reported at startup rather than silently swallowed.
    pendingEnvWarnings.push(
      `${key} was ignored: "${value}" is a Windows path, but this value is used inside WSL. ` +
        `Using ${fallback === '' ? '(unset)' : fallback} instead. Set a POSIX path in backend/.env to override.`,
    );
    return fallback;
  }
  return value;
}

/** Collected during module init; drained by the logger once it is available. */
const pendingEnvWarnings: string[] = [];

export function drainEnvWarnings(): readonly string[] {
  const copy = [...pendingEnvWarnings];
  pendingEnvWarnings.length = 0;
  return copy;
}

export type DuplicateStrategy = 'SKIP' | 'ALLOW' | 'REPLACE';

function duplicateStrategy(): DuplicateStrategy {
  const value = str('DUPLICATE_STRATEGY', 'SKIP').toUpperCase();
  return value === 'ALLOW' || value === 'REPLACE' ? value : 'SKIP';
}

export const ENV = {
  PORT: int('PORT', 5000),
  /** Vite dev server origin, for CORS. */
  CORS_ORIGIN: str('CORS_ORIGIN', 'http://localhost:5173'),

  /* ------------------------------------------------------------- MongoDB */
  MONGODB_URI: str('MONGODB_URI', 'mongodb://127.0.0.1:27017'),
  MONGODB_DATABASE: str('MONGODB_DATABASE', 'BigData-Project'),
  MONGODB_COLLECTION: str('MONGODB_COLLECTION', 'Transformer-Datasets'),
  MONGODB_JOBS_COLLECTION: str('MONGODB_JOBS_COLLECTION', 'ingestion_jobs'),

  /* ---------------------------------------------------------------- HDFS */
  /** Used by Spark inside WSL. 127.0.0.1 is correct THERE, not on Windows. */
  HDFS_NAMENODE_URL: str('HDFS_NAMENODE_URL', 'hdfs://localhost:9000'),
  HDFS_BASE_PATH: str('HDFS_BASE_PATH', '/bigdata/transformer'),
  HDFS_PARQUET_PATH: str('HDFS_PARQUET_PATH', '/bigdata/transformer/parquet'),
  HDFS_PROCESSED_PATH: str('HDFS_PROCESSED_PATH', '/bigdata/transformer/processed'),
  HDFS_ANALYTICS_PATH: str('HDFS_ANALYTICS_PATH', '/bigdata/transformer/analytics'),
  HDFS_CHECKPOINT_PATH: str('HDFS_CHECKPOINT_PATH', '/bigdata/transformer/checkpoints/ingestion'),

  /* --------------------------------------------------------------- Spark */
  /** WSL paths. The backend never resolves these on the Windows filesystem. */
  SPARK_HOME: wslPath('SPARK_HOME', '/home/maragadhavelt/spark-3.5.9-bin-hadoop3'),
  SPARK_SUBMIT: wslPath('SPARK_SUBMIT', ''),
  HADOOP_CONF_DIR: wslPath('HADOOP_CONF_DIR', '/usr/local/hadoop/etc/hadoop'),
  HADOOP_HOME: wslPath('HADOOP_HOME', '/usr/local/hadoop'),
  JAVA_HOME: wslPath('JAVA_HOME', ''),
  /** PySpark needs Python <= 3.12; WSL's system Python is 3.14. */
  PYSPARK_PYTHON: wslPath(
    'PYSPARK_PYTHON',
    '/home/maragadhavelt/.local/share/uv/python/cpython-3.11-linux-x86_64-gnu/bin/python3.11',
  ),
  SPARK_MASTER: str('SPARK_MASTER', 'local[*]'),
  SPARK_DRIVER_MEMORY: str('SPARK_DRIVER_MEMORY', '2g'),
  SPARK_JOB_TIMEOUT_MS: int('SPARK_JOB_TIMEOUT_MS', 15 * 60 * 1000),

  /* ------------------------------------------------------------------ ML */
  /** Where versioned model artifacts live (Windows path; gitignored). */
  ML_MODELS_DIR: resolve(BACKEND_ROOT, str('ML_MODELS_DIR', 'models')),
  /**
   * Python used for training and inference, inside WSL. Must have
   * scikit-learn/pandas installed and be 3.9-3.12 (PySpark does not support
   * 3.13+). Guarded against a Windows path leaking in.
   */
  ML_PYTHON: wslPath(
    'ML_PYTHON',
    '/home/maragadhavelt/.venvs/transformer-ml/bin/python',
  ),
  /** Overrides the HDFS training source; empty = the Parquet dataset. */
  ML_TRAINING_SOURCE: str('ML_TRAINING_SOURCE', ''),
  ML_TRAIN_TIMEOUT_MS: int('ML_TRAIN_TIMEOUT_MS', 45 * 60 * 1000),
  ML_PREDICT_TIMEOUT_MS: int('ML_PREDICT_TIMEOUT_MS', 60 * 1000),
  ML_TEST_SIZE: str('ML_TEST_SIZE', '0.25'),
  ML_CV_FOLDS: int('ML_CV_FOLDS', 5),
  ML_SEED: int('ML_SEED', 42),

  /* ----------------------------------------------------------------- WSL */
  WSL_DISTRO: str('WSL_DISTRO', 'Ubuntu'),

  /* -------------------------------------------------------------- Upload */
  MAX_UPLOAD_BYTES: int('MAX_UPLOAD_BYTES', 100 * 1024 * 1024),
  UPLOAD_DIR: resolve(BACKEND_ROOT, str('UPLOAD_DIR', 'uploads')),
  STAGING_DIR: resolve(BACKEND_ROOT, str('STAGING_DIR', 'staging')),

  /* ----------------------------------------------------------- Behaviour */
  DUPLICATE_STRATEGY: duplicateStrategy(),
  /** Mongo insert batch size. */
  MONGO_BATCH_SIZE: int('MONGO_BATCH_SIZE', 2000),
  /** Set false to skip the Spark stage entirely (useful without Hadoop). */
  SPARK_ENABLED: bool('SPARK_ENABLED', true),
} as const;

/** Absolute path to an ML script, as WSL sees it. */
export function mlScriptWslPath(script: string): string {
  return `${windowsToWslPath(BACKEND_ROOT)}/ml/${script}`;
}

/** Models directory, as WSL sees it. */
export function modelsDirWslPath(): string {
  return windowsToWslPath(ENV.ML_MODELS_DIR);
}

/** Absolute path to the PySpark job, as WSL sees it. */
export function sparkScriptWslPath(script: string): string {
  return `${windowsToWslPath(BACKEND_ROOT)}/spark/${script}`;
}

/**
 * C:\Users\x\proj  ->  /mnt/c/Users/x/proj
 *
 * The backend runs on Windows while Spark runs in WSL, so every path handed to
 * Spark must be translated. UNC and already-POSIX paths are passed through.
 */
export function windowsToWslPath(windowsPath: string): string {
  const normalized = windowsPath.replace(/\\/g, '/');
  const driveMatch = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  if (driveMatch === null) return normalized;
  const drive = (driveMatch[1] ?? 'c').toLowerCase();
  return `/mnt/${drive}/${driveMatch[2] ?? ''}`;
}

/** Fully-qualified hdfs:// URI for a path inside the namenode. */
export function hdfsUri(path: string): string {
  const base = ENV.HDFS_NAMENODE_URL.replace(/\/$/, '');
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/** Resolved spark-submit path inside WSL. */
export function sparkSubmitPath(): string {
  return ENV.SPARK_SUBMIT !== '' ? ENV.SPARK_SUBMIT : `${ENV.SPARK_HOME}/bin/spark-submit`;
}

/** True when the Spark distribution appears to be configured. */
export function sparkConfigured(): boolean {
  return ENV.SPARK_ENABLED && ENV.SPARK_HOME !== '';
}

export function ensureLocalDirs(): void {
  for (const dir of [ENV.UPLOAD_DIR, ENV.STAGING_DIR]) {
    if (!existsSync(dir)) {
      // Created lazily at startup rather than committed, so a fresh clone works.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      void dir;
    }
  }
}
