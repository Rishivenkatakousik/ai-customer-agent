import { createClient } from 'redis';
import { env } from '../config/env.js';
import { logger } from './logger.js';

type Client = ReturnType<typeof createClient>;

let client: Client | undefined;

/** Lazily-created shared client. Commands issued before it connects are queued. */
export function getRedis(): Client {
  if (!client) {
    client = createClient({ url: env.REDIS_URL });
    client.on('error', (err: Error) => logger.warn({ err: err.message }, 'redis connection error'));
    client.connect().catch((err: Error) => logger.warn({ err: err.message }, 'redis connect failed'));
  }
  return client;
}

export async function closeRedis(): Promise<void> {
  if (!client) return;
  const closing = client;
  client = undefined;
  await closing.quit().catch(() => undefined);
}
