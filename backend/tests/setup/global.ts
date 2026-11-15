import fs from 'node:fs/promises';
import { prepareTestDatabase } from './prepare.js';

/** Runs once before the whole suite: make sure the test database exists and is migrated. */
export default async function setup() {
  const { uploadDir } = await prepareTestDatabase();
  await fs.rm(uploadDir, { recursive: true, force: true });

  return async () => {
    await fs.rm(uploadDir, { recursive: true, force: true });
  };
}
