import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

const backendRoot = path.resolve(import.meta.dirname, '../..');
const repoRoot = path.resolve(backendRoot, '..');

// backend/.env wins over the repo-root .env; real environment variables win over both.
dotenv.config({ path: path.join(backendRoot, '.env'), quiet: true });
dotenv.config({ path: path.join(repoRoot, '.env'), quiet: true });

const secret = z.string().min(32, 'must be at least 32 characters (openssl rand -hex 32)');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  BACKEND_PORT: z.coerce.number().int().positive().default(4000),
  /** Number of proxy hops to trust for client IPs (0 = none). Set to 1 behind Caddy/nginx. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  JWT_SECRET: secret,
  /**
   * Set to the old secret while rotating JWT_SECRET: sessions signed with it stay
   * valid (new ones use JWT_SECRET). Remove it once JWT_EXPIRES_IN has passed.
   */
  JWT_SECRET_PREVIOUS: z.preprocess((value) => (value === '' ? undefined : value), secret.optional()),
  JWT_EXPIRES_IN: z.string().default('7d'),
  DELEGATION_JWT_SECRET: secret,
  DELEGATION_JWT_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  SERVICE_TOKEN: secret,

  FRONTEND_URL: z.string().default('http://localhost:3000'),
  AI_SERVICE_URL: z.string().default('http://localhost:8000'),

  /** Password for the restricted `ai_service` Postgres role. Applied by `npm run db:migrate`. */
  AI_SERVICE_DB_PASSWORD: z.string().optional(),

  UPLOAD_DIR: z.string().default('./uploads'),
  MAX_UPLOAD_MB: z.coerce.number().positive().default(10),

  /** Rate limits (requests per window). */
  RATE_LIMIT_API_PER_MINUTE: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_AUTH_PER_15_MIN: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_CHAT_PER_MINUTE: z.coerce.number().int().positive().default(20),
  RATE_LIMIT_UPLOAD_PER_HOUR: z.coerce.number().int().positive().default(30),

  /** Business rules. */
  CANCELLATION_WINDOW_HOURS: z.coerce.number().positive().default(48),
  REFUND_WINDOW_DAYS: z.coerce.number().positive().default(30),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
  throw new Error(`Invalid environment configuration:\n${problems}`);
}

export const env = {
  ...parsed.data,
  // A relative UPLOAD_DIR is resolved from the repo root so the backend and the
  // AI service agree on the same folder regardless of where each is started.
  UPLOAD_DIR: path.resolve(repoRoot, parsed.data.UPLOAD_DIR),
  isProduction: parsed.data.NODE_ENV === 'production',
  isTest: parsed.data.NODE_ENV === 'test',
};

export type Env = typeof env;
