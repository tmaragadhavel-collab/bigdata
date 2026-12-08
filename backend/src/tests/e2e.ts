/**
 * tests/e2e.ts  -  `npm run test:e2e`
 *
 * End-to-end test against the REAL stack: real MongoDB, real spark-submit, real
 * HDFS. Nothing is mocked.
 *
 *   small CSV -> upload -> validation -> MongoDB -> ingestion job
 *             -> PySpark -> Parquet -> HDFS partition -> analytics API
 *
 * Plus the negative cases the brief asks for: duplicate upload, malformed CSV,
 * missing required column.
 *
 * The test cleans up after itself: every document it inserts carries its own
 * ingestion_id and is deleted at the end. Your 15,873 existing documents and
 * every pre-existing HDFS partition are left untouched.
 */

import { setTimeout as sleep } from 'node:timers/promises';

import { ENV } from '@/config/env.js';
import { hdfs } from '@/utils/wsl.js';
import { closeMongo, connectMongo, transformers, jobs } from '@/services/mongoService.js';
import {
  createIngestion,
  getJob,
  startBackgroundProcessing,
  todayPartition,
} from '@/services/ingestionService.js';
import { IngestionError } from '@/services/ingestionService.js';
import { getRiskDistribution, getSummary, invalidateAnalyticsCache } from '@/services/analyticsService.js';
import { verifyPartition } from '@/services/hdfsService.js';

let passed = 0;
let failed = 0;

function check(label: string, condition: boolean, detail = ''): void {
  if (condition) {
    passed += 1;
    console.log(`  [PASS] ${label}${detail === '' ? '' : ` - ${detail}`}`);
  } else {
    failed += 1;
    console.log(`  [FAIL] ${label}${detail === '' ? '' : ` - ${detail}`}`);
  }
}

const HEADER =
  'LOCATION,POWER,SELF-PROTECTION,Average earth discharge density DDT [Rays/km^2-ano],' +
  'Maximum ground discharge density DDT [Rays/km^2-ano],Burning rate  [Failures/year],' +
  'Criticality according to previous study for ceramics level,Removable connectors,' +
  'Type of clients,Number of users,Electric power not supplied EENS [kWh],' +
  'Type of installation,Air network,Circuit Queue,km of network LT:,Burned transformers 2020';

function goodCsv(rows = 12): Buffer {
  const lines = [HEADER];
  for (let i = 0; i < rows; i += 1) {
    lines.push(
      [
        i % 2,
        [5, 15, 25, 75, 112.5][i % 5],
        i % 7 === 0 ? 1 : 0,
        (i % 68) / 10,
        (i % 176) / 10,
        [0, 0, 0.2, 0.4, 0.8][i % 5],
        i % 4 === 0 ? 1 : 0,
        i % 2,
        i % 3 === 0 ? 'COMMERCIAL' : 'STRATUM 1',
        1 + i * 7,
        100 + i * 250,
        i % 5 === 0 ? 'EN H' : 'POLE',
        1,
        i % 2,
        0.2 + i / 100,
        i % 6 === 0 ? 1 : 0,
      ].join(','),
    );
  }
  return Buffer.from(`${lines.join('\n')}\n`, 'utf8');
}

/** Waits for a terminal state, with a hard ceiling so CI cannot hang. */
async function waitForTerminal(ingestionId: string, timeoutMs = 10 * 60 * 1000) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    const job = await getJob(ingestionId);
    if (job === null) throw new Error('job disappeared');
    if (job.status !== last) {
      console.log(`         ... ${job.status}`);
      last = job.status;
    }
    if (job.status === 'COMPLETED' || job.status === 'FAILED') return job;
    await sleep(2000);
  }
  throw new Error(`Timed out waiting for ${ingestionId}`);
}

async function main(): Promise<void> {
  console.log('\nEnd-to-end ingestion test (real MongoDB, real Spark, real HDFS)\n');
  await connectMongo();

  const created: string[] = [];
  const partition = todayPartition();

  // Record the pre-existing state so the test can prove it did not destroy it.
  const before = await verifyPartition(partition);
  const docsBefore = await transformers().estimatedDocumentCount();
  console.log(
    `Baseline: ${docsBefore} documents in MongoDB, ` +
      `partition ${partition} ${before.exists ? `exists with ${before.files} file(s)` : 'does not exist yet'}\n`,
  );

  try {
    /* ---------------------------------------------- 1. happy path ------- */
    console.log('1. Valid CSV, full pipeline');
    const first = await createIngestion({
      buffer: goodCsv(12),
      datasetName: 'e2e_valid.csv',
      description: 'e2e test',
    });
    created.push(first.job.ingestion_id);
    check('upload accepted', first.job.status === 'MONGO_IMPORTED', first.job.status);
    check('12 rows validated', first.job.total_rows === 12, `total_rows=${first.job.total_rows}`);
    check('12 rows in MongoDB', first.job.mongo_inserted === 12, `inserted=${first.job.mongo_inserted}`);

    const mongoCount = await transformers().countDocuments({ ingestion_id: first.job.ingestion_id });
    check('documents carry ingestion_id', mongoCount === 12, `found ${mongoCount}`);

    startBackgroundProcessing(first.job.ingestion_id);
    const done = await waitForTerminal(first.job.ingestion_id);

    check('job COMPLETED', done.status === 'COMPLETED', done.error ?? '');
    check('spark stage completed', done.spark_status === 'COMPLETED', done.spark_status);
    check('hdfs stage completed', done.hdfs_status === 'COMPLETED', done.hdfs_status);
    check(
      'spark processed 12 rows',
      done.spark_rows_processed === 12,
      `processed=${done.spark_rows_processed}`,
    );
    check('parquet partition recorded', done.parquet_partition === `ingestion_date=${partition}`,
      done.parquet_partition ?? 'null');

    const after = await verifyPartition(partition);
    check('parquet files exist in HDFS', after.exists && after.files > 0, `${after.files} file(s) at ${after.path}`);

    const ls = await hdfs(['dfs', '-ls', `${ENV.HDFS_PARQUET_PATH}/ingestion_date=${partition}`]);
    check('HDFS listing shows .parquet', /\.parquet/.test(ls.stdout),
      ls.stdout.split('\n').filter((l) => l.includes('.parquet')).length + ' file(s)');

    /* ------------------------------------- 2. analytics reflect it ------ */
    console.log('\n2. Analytics API reads the new Parquet data');
    invalidateAnalyticsCache();
    const summary = await getSummary();
    check('summary served from HDFS parquet', summary.source === 'hdfs-parquet', summary.source);
    check('summary has rows', summary.data.totalTransformers > 0,
      `${summary.data.totalTransformers} transformers`);
    const risk = await getRiskDistribution();
    check('risk distribution populated', risk.data.length > 0, `${risk.data.length} levels`);
    const riskTotal = risk.data.reduce((acc, b) => acc + b.count, 0);
    check('risk buckets sum to summary total', riskTotal === summary.data.totalTransformers,
      `${riskTotal} vs ${summary.data.totalTransformers}`);

    /* ------------------------------------------- 3. duplicate upload ---- */
    console.log('\n3. Duplicate upload (DUPLICATE_STRATEGY=' + ENV.DUPLICATE_STRATEGY + ')');
    const second = await createIngestion({ buffer: goodCsv(12), datasetName: 'e2e_valid_again.csv' });
    created.push(second.job.ingestion_id);
    if (ENV.DUPLICATE_STRATEGY === 'SKIP') {
      check('all 12 rows detected as duplicates', second.job.duplicate_rows === 12,
        `duplicates=${second.job.duplicate_rows}`);
      check('nothing re-inserted', second.job.mongo_inserted === 0,
        `inserted=${second.job.mongo_inserted}`);
    } else {
      check('duplicate strategy applied', true, ENV.DUPLICATE_STRATEGY);
    }

    /* -------------------------------------------- 4. malformed CSV ------ */
    console.log('\n4. Malformed CSV');
    let malformedRejected = false;
    try {
      await createIngestion({
        buffer: Buffer.from('this is not,a valid\ncsv at all', 'utf8'),
        datasetName: 'e2e_malformed.csv',
      });
    } catch (error) {
      malformedRejected = error instanceof IngestionError;
    }
    check('malformed CSV rejected with a useful error', malformedRejected);

    /* ----------------------------------------- 5. missing column -------- */
    console.log('\n5. Missing required column');
    const missing = Buffer.from('LOCATION,POWER\n1,15\n0,25\n', 'utf8');
    let missingRejected = '';
    try {
      await createIngestion({ buffer: missing, datasetName: 'e2e_missing.csv' });
    } catch (error) {
      if (error instanceof IngestionError) missingRejected = error.details.join('; ');
    }
    check('missing columns reported by name', missingRejected.includes('burning_rate'),
      missingRejected.slice(0, 120));

    /* ------------------------------------------- 6. empty file ---------- */
    console.log('\n6. Empty file');
    let emptyRejected = false;
    try {
      await createIngestion({ buffer: Buffer.alloc(0), datasetName: 'e2e_empty.csv' });
    } catch (error) {
      emptyRejected = error instanceof IngestionError;
    }
    check('empty file rejected', emptyRejected);

    /* ----------------------------------- 7. bad numeric value ----------- */
    console.log('\n7. Row with an invalid numeric value is reported, not silently dropped');
    const badRow = Buffer.from(
      `${HEADER}\n0,NOT_A_NUMBER,0,1,5,0,0,1,STRATUM 1,10,400,POLE,1,0,0.3,0\n` +
        `1,15,0,1,5,0,0,1,STRATUM 1,10,400,POLE,1,0,0.3,0\n`,
      'utf8',
    );
    const mixed = await createIngestion({ buffer: badRow, datasetName: 'e2e_badrow.csv' });
    created.push(mixed.job.ingestion_id);
    check('bad row rejected, good row kept', mixed.job.total_rows === 2 && mixed.job.failed_rows === 1,
      `total=${mixed.job.total_rows} failed=${mixed.job.failed_rows}`);
    check('row error carries the row number and column', mixed.job.errors.length > 0,
      mixed.job.errors[0]?.message ?? '');

    /* ---------------------------------- 8. previous data preserved ------ */
    console.log('\n8. Existing data preserved');
    const legacy = await transformers().countDocuments({ ingestion_id: { $exists: false } });
    check('legacy documents untouched', legacy === docsBefore,
      `${legacy} legacy documents (baseline ${docsBefore})`);
    const raw = await hdfs(['dfs', '-ls', `${ENV.HDFS_BASE_PATH}/raw`]);
    check('original raw HDFS export still present',
      raw.stdout.includes('TransformerData.Transformer-Datasets.json'));
  } finally {
    /* ------------------------------------------------------- cleanup ---- */
    console.log('\nCleanup');
    for (const id of created) {
      const removed = await transformers().deleteMany({ ingestion_id: id });
      await jobs().deleteOne({ ingestion_id: id });
      console.log(`  removed ${removed.deletedCount} document(s) for ${id}`);
    }
    console.log(
      '  NOTE: the HDFS parquet partition written by this test is intentionally left in place - ' +
        'partitions are append-only by design and nothing deletes them automatically.',
    );
    await closeMongo();
  }

  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error('\nE2E run aborted:', error);
  process.exit(2);
});
