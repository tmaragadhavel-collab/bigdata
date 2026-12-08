/**
 * server.ts
 *
 * Express entry point. Starts on Windows next to the Vite frontend and reaches
 * Hadoop/Spark through WSL (see utils/wsl.ts for why).
 */

import { mkdir } from 'node:fs/promises';

import cors from 'cors';
import express from 'express';

import { ENV, drainEnvWarnings } from '@/config/env.js';
import { log } from '@/utils/logger.js';
import { router } from '@/routes/index.js';
import { closeMongo, connectMongo } from '@/services/mongoService.js';
import { checkHdfsHealth, ensureHdfsLayout } from '@/services/hdfsService.js';
import { checkSparkAvailable } from '@/services/sparkService.js';

async function main(): Promise<void> {
  await mkdir(ENV.UPLOAD_DIR, { recursive: true });
  await mkdir(ENV.STAGING_DIR, { recursive: true });

  const app = express();
  app.use(cors({ origin: ENV.CORS_ORIGIN.split(',').map((o) => o.trim()) }));
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', router);

  app.use((_req, res) => {
    res.status(404).json({ success: false, error: 'Unknown endpoint' });
  });

  // Final error net: never leak a stack trace to the client.
  app.use(
    (
      error: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      log.error('SERVER', error.stack ?? error.message);
      res.status(500).json({ success: false, error: error.message });
    },
  );

  // Surface any environment value that was rejected as unusable inside WSL.
  for (const warning of drainEnvWarnings()) log.warn('SERVER', warning);

  await connectMongo();

  const server = app.listen(ENV.PORT, () => {
    log.info('SERVER', `Listening on http://localhost:${ENV.PORT}`);
    log.info('SERVER', `CORS origin: ${ENV.CORS_ORIGIN}`);
  });

  // Dependency probe at startup. Problems are reported loudly but are NOT
  // fatal: CSV upload into MongoDB still works without Spark, and the operator
  // should see a running server with a clear diagnosis rather than a crash.
  void (async () => {
    const hdfsHealth = await checkHdfsHealth();
    if (hdfsHealth.ok) {
      log.info('HDFS', `${hdfsHealth.namenode} reachable`);
      await ensureHdfsLayout();
    } else {
      log.warn('HDFS', `NOT ready: ${hdfsHealth.detail}`);
    }

    const spark = await checkSparkAvailable();
    if (spark.ok) log.info('SPARK', `Ready: ${spark.detail}`);
    else log.warn('SPARK', `NOT ready: ${spark.detail}`);
  })();

  const shutdown = (signal: string): void => {
    log.info('SERVER', `${signal} received, shutting down`);
    server.close(() => {
      void closeMongo().then(() => process.exit(0));
    });
    // Do not hang forever on a stuck connection.
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  log.error('SERVER', `Startup failed: ${message}`);
  if (/ECONNREFUSED|ServerSelection/i.test(message)) {
    log.error(
      'SERVER',
      'MongoDB appears to be down. Start the MongoDB service, then retry.',
    );
  }
  process.exit(1);
});
