import { afterAll } from 'vitest';
import { pool } from '../../src/db/index.js';

// Each test file gets its own module graph, and so its own connection pool.
afterAll(async () => {
  await pool.end();
});
