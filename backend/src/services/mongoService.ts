/**
 * services/mongoService.ts
 *
 * The only module that talks to MongoDB. The backend runs on Windows, where
 * mongod listens on 127.0.0.1:27017, so this connection is direct and local.
 * (Spark cannot use this path - see sparkService.ts.)
 */

import { MongoClient, type Collection, type Db } from 'mongodb';

import { ENV } from '@/config/env.js';
import { log } from '@/utils/logger.js';
import type { IngestionJob, TransformerDocument } from '@/models/types.js';

let client: MongoClient | null = null;
let db: Db | null = null;

export async function connectMongo(): Promise<Db> {
  if (db !== null) return db;
  client = new MongoClient(ENV.MONGODB_URI, {
    serverSelectionTimeoutMS: 8000,
    retryWrites: true,
  });
  await client.connect();
  db = client.db(ENV.MONGODB_DATABASE);
  log.info('MONGODB', `Connected to ${ENV.MONGODB_DATABASE} at ${redactUri(ENV.MONGODB_URI)}`);
  await ensureIndexes();
  return db;
}

export async function closeMongo(): Promise<void> {
  await client?.close();
  client = null;
  db = null;
}

/** Never log credentials, even at debug level. */
export function redactUri(uri: string): string {
  return uri.replace(/\/\/([^:@/]+):([^@]+)@/, '//$1:***@');
}

export function transformers(): Collection<TransformerDocument> {
  if (db === null) throw new Error('MongoDB not connected. Call connectMongo() first.');
  return db.collection<TransformerDocument>(ENV.MONGODB_COLLECTION);
}

export function jobs(): Collection<IngestionJob> {
  if (db === null) throw new Error('MongoDB not connected. Call connectMongo() first.');
  return db.collection<IngestionJob>(ENV.MONGODB_JOBS_COLLECTION);
}

/**
 * Indexes the pipeline depends on.
 *
 * `ingestion_id` is the critical one: incremental ingestion means Spark reads
 * only the current batch, and the staging export filters on it.
 *
 * The duplicate index is intentionally NOT unique - the duplicate strategy is
 * configurable (SKIP/ALLOW/REPLACE), so uniqueness is enforced in application
 * code rather than by a constraint that would make ALLOW impossible.
 */
async function ensureIndexes(): Promise<void> {
  await transformers().createIndex({ ingestion_id: 1 }, { name: 'idx_ingestion_id' });
  await transformers().createIndex({ ingestion_date: 1 }, { name: 'idx_ingestion_date' });
  await transformers().createIndex({ record_hash: 1 }, { name: 'idx_record_hash' });
  await jobs().createIndex({ ingestion_id: 1 }, { name: 'idx_job_ingestion_id', unique: true });
  await jobs().createIndex({ created_at: -1 }, { name: 'idx_job_created' });
  log.info('MONGODB', 'Indexes ensured on transformers and ingestion_jobs');
}

/** Hashes already present, so a re-upload of the same CSV can be detected. */
export async function existingHashes(hashes: readonly string[]): Promise<Set<string>> {
  if (hashes.length === 0) return new Set();
  const found = await transformers()
    .find({ record_hash: { $in: [...hashes] } }, { projection: { record_hash: 1 } })
    .toArray();
  return new Set(found.map((d) => d.record_hash));
}

export async function insertTransformerBatch(
  docs: readonly TransformerDocument[],
): Promise<number> {
  if (docs.length === 0) return 0;
  let inserted = 0;
  for (let i = 0; i < docs.length; i += ENV.MONGO_BATCH_SIZE) {
    const slice = docs.slice(i, i + ENV.MONGO_BATCH_SIZE);
    // ordered:false so one bad document cannot abort the remainder of the batch.
    const result = await transformers().insertMany([...slice], { ordered: false });
    inserted += result.insertedCount;
  }
  return inserted;
}

/** REPLACE strategy: drop prior copies of these hashes before inserting. */
export async function deleteByHashes(hashes: readonly string[]): Promise<number> {
  if (hashes.length === 0) return 0;
  const result = await transformers().deleteMany({ record_hash: { $in: [...hashes] } });
  return result.deletedCount;
}

/** Used by retry, so a re-run of the same ingestion_id cannot duplicate rows. */
export async function deleteByIngestionId(ingestionId: string): Promise<number> {
  const result = await transformers().deleteMany({ ingestion_id: ingestionId });
  return result.deletedCount;
}

export async function countByIngestionId(ingestionId: string): Promise<number> {
  return transformers().countDocuments({ ingestion_id: ingestionId });
}

export async function totalTransformerCount(): Promise<number> {
  return transformers().estimatedDocumentCount();
}

/** Streams one ingestion's documents, so a large batch is never fully buffered. */
export function streamIngestion(ingestionId: string) {
  return transformers()
    .find({ ingestion_id: ingestionId }, { projection: { _id: 0 } })
    .stream();
}
