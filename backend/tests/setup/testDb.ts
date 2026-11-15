import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';

/**
 * Works out where tests run, without importing src/config/env (which would lock in
 * the development settings). Tests use "<database>_test" on the same Postgres
 * server and a throwaway upload folder, so they never touch development data.
 */
export function testEnvironment() {
  const backendRoot = path.resolve(import.meta.dirname, '../..');
  dotenv.config({ path: [path.join(backendRoot, '.env'), path.join(backendRoot, '../.env')], quiet: true });

  const devUrl = process.env.DATABASE_URL;
  if (!devUrl) throw new Error('DATABASE_URL is not set (copy .env.example to .env at the repo root)');

  const testUrl = new URL(devUrl);
  const databaseName = `${testUrl.pathname.replace(/^\//, '').replace(/_test$/, '')}_test`;
  testUrl.pathname = `/${databaseName}`;

  return {
    devUrl,
    testUrl: testUrl.toString(),
    databaseName,
    uploadDir: path.join(os.tmpdir(), 'support-backend-test-uploads'),
  };
}
