import { createApp } from './app.js';
import { env } from './config/env.js';
import { pool } from './db/index.js';
import { logger } from './utils/logger.js';
import { closeRedis } from './utils/redis.js';

const app = createApp();

const server = app.listen(env.BACKEND_PORT, () => {
  logger.info(`backend listening on http://localhost:${env.BACKEND_PORT} (${env.NODE_ENV})`);
});

let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down`);

  // Stop taking new requests, let in-flight ones finish, then release connections.
  const forced = setTimeout(() => {
    logger.error('shutdown timed out, forcing exit');
    process.exit(1);
  }, 10_000);
  forced.unref();

  server.close(async () => {
    await Promise.allSettled([pool.end(), closeRedis()]);
    process.exit(0);
  });
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
