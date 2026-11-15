import dotenv from 'dotenv';
import { defineConfig } from 'drizzle-kit';

// drizzle-kit is always run from backend/ (npm scripts), so these are relative to it.
// backend/.env wins over the repo-root .env; real environment variables win over both.
dotenv.config({ path: ['.env', '../.env'], quiet: true });

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set (copy .env.example to .env at the repo root)');
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  dbCredentials: { url: process.env.DATABASE_URL },
  strict: true,
  verbose: true,
});
