/**
 * Creates the public demo customer used by the login page's "Demo customer" button.
 *
 *   npm run user:create-demo
 *
 * In the production stack:
 *
 *   docker compose -f docker-compose.prod.yml run --rm --no-deps backend node dist/db/createDemoCustomer.js
 *
 * Only a customer account. It never creates or changes an admin, and it refuses to touch an
 * existing account that is not a customer. Safe to run again: it resets the demo password.
 */
import { eq } from 'drizzle-orm';
import { hashPassword } from '../utils/password.js';
import { db, pool } from './index.js';
import { users } from './schema.js';

// Public on purpose: the login page shows these. Must match the "Demo customer" button.
const DEMO_EMAIL = 'demo@example.com';
const DEMO_PASSWORD = 'Demo1234!';
const DEMO_NAME = 'Demo Customer';

async function main() {
  const passwordHash = await hashPassword(DEMO_PASSWORD);
  const [existing] = await db.select({ id: users.id, role: users.role }).from(users).where(eq(users.email, DEMO_EMAIL));

  if (!existing) {
    await db.insert(users).values({ email: DEMO_EMAIL, name: DEMO_NAME, passwordHash, role: 'customer' });
    console.log(`Created demo customer ${DEMO_EMAIL}.`);
    return;
  }
  if (existing.role !== 'customer') {
    console.error(`${DEMO_EMAIL} exists with role "${existing.role}". Refusing to change it.`);
    process.exitCode = 1;
    return;
  }
  await db.update(users).set({ passwordHash }).where(eq(users.id, existing.id));
  console.log(`Demo customer ${DEMO_EMAIL} already exists; password reset.`);
}

try {
  await main();
} finally {
  await pool.end();
}
