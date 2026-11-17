import type { Request } from 'express';
import { ipKeyGenerator, rateLimit, type Options } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { env } from '../config/env.js';
import { getRedis } from '../utils/redis.js';

type LimiterOptions = {
  /** Redis key prefix; also makes each limiter count separately. */
  name: string;
  windowMs: number;
  limit: number;
  message: string;
  keyGenerator?: Options['keyGenerator'];
};

function createLimiter({ name, windowMs, limit, message, keyGenerator }: LimiterOptions) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    // Tests use the default in-memory store and are never throttled.
    skip: () => env.isTest,
    ...(env.isTest
      ? {}
      : {
          store: new RedisStore({
            prefix: `rl:${name}:`,
            sendCommand: (...args: string[]) => getRedis().sendCommand(args),
          }),
        }),
    // If Redis is unreachable, let requests through instead of failing the whole API.
    passOnStoreError: true,
    ...(keyGenerator ? { keyGenerator } : {}),
    handler: (_req, res) => {
      res.status(429).json({ error: { code: 'RATE_LIMITED', message }, requestId: res.getHeader('X-Request-ID') });
    },
  });
}

const byUserOrIp = (req: Request) => (req.actor ? `user:${req.actor.userId}` : ipKeyGenerator(req.ip ?? ''));

/** Baseline for the whole public API. */
export const apiLimiter = createLimiter({
  name: 'api',
  windowMs: 60_000,
  limit: env.RATE_LIMIT_API_PER_MINUTE,
  message: 'Too many requests. Please slow down.',
});

/** Login/registration: slows down password guessing. */
export const authLimiter = createLimiter({
  name: 'auth',
  windowMs: 15 * 60_000,
  limit: env.RATE_LIMIT_AUTH_PER_15_MIN,
  message: 'Too many attempts. Please try again in a few minutes.',
});

/** Chat turns: each one costs model calls, so this is the tightest limit. Use after `authenticate`. */
export const chatLimiter = createLimiter({
  name: 'chat',
  windowMs: 60_000,
  limit: env.RATE_LIMIT_CHAT_PER_MINUTE,
  message: 'You are sending messages too quickly. Please wait a moment.',
  keyGenerator: byUserOrIp,
});

/** Knowledge-base uploads (use after `authenticate` so it counts per user). */
export const uploadLimiter = createLimiter({
  name: 'upload',
  windowMs: 60 * 60_000,
  limit: env.RATE_LIMIT_UPLOAD_PER_HOUR,
  message: 'Upload limit reached. Please try again later.',
  keyGenerator: byUserOrIp,
});
