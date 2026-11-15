import pg from 'pg';
import { runMigrations } from '../../src/db/migrator.js';
import { testEnvironment } from './testDb.js';

/** Creates the "<database>_test" database if needed and brings it up to the latest migration. */
export async function prepareTestDatabase() {
  const environment = testEnvironment();

  const admin = new pg.Client({ connectionString: environment.devUrl });
  await admin.connect();
  try {
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [environment.databaseName]);
    if (existing.rowCount === 0) await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(environment.databaseName)}`);
  } finally {
    await admin.end();
  }

  await runMigrations({ databaseUrl: environment.testUrl });
  return environment;
}
