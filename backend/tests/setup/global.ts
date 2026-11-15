import fs from 'node:fs/promises';
import pg from 'pg';
import { runMigrations } from '../../src/db/migrator.js';
import { testEnvironment } from './testDb.js';

/** Runs once before the whole suite: make sure the test database exists and is migrated. */
export default async function setup() {
  const { devUrl, testUrl, databaseName, uploadDir } = testEnvironment();

  const admin = new pg.Client({ connectionString: devUrl });
  await admin.connect();
  try {
    const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName]);
    if (existing.rowCount === 0) await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(databaseName)}`);
  } finally {
    await admin.end();
  }

  await runMigrations({ databaseUrl: testUrl });
  await fs.rm(uploadDir, { recursive: true, force: true });

  return async () => {
    await fs.rm(uploadDir, { recursive: true, force: true });
  };
}
