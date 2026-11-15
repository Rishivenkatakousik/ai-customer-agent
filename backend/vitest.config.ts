import { defineConfig } from 'vitest/config';
import { testEnvironment } from './tests/setup/testDb.js';

const { testUrl, uploadDir } = testEnvironment();

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/setup/global.ts'],
    setupFiles: ['tests/setup/teardown.ts'],
    // Every test file shares one database, so files run one at a time.
    fileParallelism: false,
    testTimeout: 15_000,
    hookTimeout: 30_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testUrl,
      UPLOAD_DIR: uploadDir,
      LOG_LEVEL: 'silent',
    },
  },
});
