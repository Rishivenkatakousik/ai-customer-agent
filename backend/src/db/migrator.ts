import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

const migrationsFolder = path.resolve(import.meta.dirname, 'migrations');

/**
 * Applies pending migrations. Deliberately takes its settings as arguments instead
 * of importing config/env, so the test setup can point it at the test database.
 */
export async function runMigrations(options: { databaseUrl: string; aiServicePassword?: string }) {
  const pool = new pg.Pool({ connectionString: options.databaseUrl, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder });

    if (options.aiServicePassword) {
      // Utility statements cannot take bind parameters, so the literal is escaped by pg.
      const password = pg.escapeLiteral(options.aiServicePassword);
      await pool.query(`ALTER ROLE ai_service WITH LOGIN PASSWORD ${password}`);
    }
  } finally {
    await pool.end();
  }
}
