import { env } from '../config/env.js';
import { runMigrations } from './migrator.js';

await runMigrations({
  databaseUrl: env.DATABASE_URL,
  aiServicePassword: env.AI_SERVICE_DB_PASSWORD,
});

console.log('Migrations applied.');
if (!env.AI_SERVICE_DB_PASSWORD) {
  console.warn('AI_SERVICE_DB_PASSWORD is not set: the ai_service role exists but cannot log in yet.');
}
