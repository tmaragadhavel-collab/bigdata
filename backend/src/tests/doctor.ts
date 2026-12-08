/**
 * tests/doctor.ts  -  `npm run doctor`
 *
 * Probes every dependency the pipeline needs and prints exactly what is wrong
 * and how to fix it. Run this first whenever an upload fails.
 */

import { ENV, hdfsUri, sparkSubmitPath } from '@/config/env.js';
import { runInWsl, wslAvailable } from '@/utils/wsl.js';
import { checkHdfsHealth, listPartitions } from '@/services/hdfsService.js';
import { checkSparkAvailable } from '@/services/sparkService.js';
import { connectMongo, closeMongo, transformers } from '@/services/mongoService.js';

const pass = (label: string, detail = ''): void =>
  console.log(`  [ OK ]  ${label}${detail === '' ? '' : ` - ${detail}`}`);
const fail = (label: string, detail: string, fix?: string): void => {
  console.log(`  [FAIL]  ${label} - ${detail}`);
  if (fix !== undefined) console.log(`          fix: ${fix}`);
};

async function main(): Promise<void> {
  console.log('\nTransformer ingestion pipeline - dependency check\n');
  let problems = 0;

  /* ----------------------------------------------------------- MongoDB */
  console.log('MongoDB');
  try {
    await connectMongo();
    const count = await transformers().estimatedDocumentCount();
    pass(`${ENV.MONGODB_DATABASE}.${ENV.MONGODB_COLLECTION}`, `${count} documents`);
  } catch (error) {
    problems += 1;
    fail(
      'connection',
      error instanceof Error ? error.message : String(error),
      'Start the MongoDB service, or correct MONGODB_URI in backend/.env',
    );
  }

  /* ---------------------------------------------------------------- WSL */
  console.log('\nWSL');
  const wsl = await wslAvailable();
  if (wsl) pass(`distro ${ENV.WSL_DISTRO}`, 'reachable');
  else {
    problems += 1;
    fail('wsl.exe', 'no response', `Run: wsl -d ${ENV.WSL_DISTRO} -- echo ok`);
  }

  /* --------------------------------------------------------------- HDFS */
  console.log('\nHDFS');
  const hdfsHealth = await checkHdfsHealth();
  if (hdfsHealth.ok) {
    pass(hdfsHealth.namenode, hdfsHealth.detail);
    const partitions = await listPartitions();
    if (partitions.length === 0) {
      console.log('  [INFO]  no parquet partitions yet - upload a CSV to create one');
    } else {
      for (const p of partitions) {
        pass(`partition ${p.partition}`, `${p.files} file(s), ${(p.bytes / 1024).toFixed(0)} KB`);
      }
    }
  } else {
    problems += 1;
    fail(
      hdfsHealth.namenode,
      hdfsHealth.detail,
      'In WSL: /usr/local/hadoop/sbin/start-dfs.sh   (check with: jps)',
    );
  }

  /* -------------------------------------------------------------- Spark */
  console.log('\nSpark');
  const spark = await checkSparkAvailable();
  if (spark.ok) pass(sparkSubmitPath(), spark.detail);
  else {
    problems += 1;
    fail('spark-submit', spark.detail, 'See README "Installing Spark" and set SPARK_HOME in backend/.env');
  }

  /* -------------------------------------------------- Java inside WSL */
  console.log('\nJava (inside WSL)');
  const java = await runInWsl('java -version 2>&1 | head -1', { timeoutMs: 30_000 });
  if (java.code === 0) pass('java', java.stdout.trim());
  else {
    problems += 1;
    fail('java', java.stderr.trim() || `exit ${java.code}`, 'Install OpenJDK 11 in WSL');
  }

  /* ------------------------------------------------------------ summary */
  console.log('\nPaths');
  console.log(`  parquet   ${hdfsUri(ENV.HDFS_PARQUET_PATH)}`);
  console.log(`  analytics ${hdfsUri(ENV.HDFS_ANALYTICS_PATH)}`);
  console.log(`  staging   ${ENV.STAGING_DIR}`);

  console.log(
    problems === 0
      ? '\nAll dependencies ready. The full pipeline can run.\n'
      : `\n${problems} problem(s) found. Upload into MongoDB still works; the Spark/HDFS stage will report FAILED until they are fixed.\n`,
  );

  await closeMongo();
  process.exit(problems === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(2);
});
