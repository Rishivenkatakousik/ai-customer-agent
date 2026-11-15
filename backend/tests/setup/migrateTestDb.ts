/**
 * npm run db:migrate:test
 *
 * Prepares the test database without running the backend tests. The AI service's
 * integration tests use the same database and need its schema to exist.
 */
import { prepareTestDatabase } from './prepare.js';

const { databaseName } = await prepareTestDatabase();
console.log(`Test database "${databaseName}" is migrated.`);
