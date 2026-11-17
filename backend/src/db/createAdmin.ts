/**
 * Creates an admin account, or promotes an existing account to admin.
 *
 *   ADMIN_PASSWORD='...' npm run user:create-admin -- admin@example.com "Avery Admin"
 *
 * In the production stack (password read without echoing, so it stays out of shell history):
 *
 *   read -rs ADMIN_PASSWORD && export ADMIN_PASSWORD
 *   docker compose -f docker-compose.prod.yml run --rm -e ADMIN_PASSWORD backend \
 *     node dist/db/createAdmin.js admin@example.com "Avery Admin"
 */
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { hashPassword } from '../utils/password.js';
import { db, pool } from './index.js';
import { users } from './schema.js';

const input = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('must be a valid email address')),
  name: z.string().trim().min(1, 'is required').max(100),
  password: z.string().min(12, 'must be at least 12 characters for an admin').max(128),
});

async function main() {
  const [email, ...nameParts] = process.argv.slice(2);
  const parsed = input.safeParse({ email, name: nameParts.join(' ') || 'Administrator', password: process.env.ADMIN_PASSWORD ?? '' });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) console.error(`  ${issue.path.join('.') || 'input'}: ${issue.message}`);
    console.error('\nUsage: ADMIN_PASSWORD=... createAdmin <email> [name]');
    process.exitCode = 1;
    return;
  }

  const { email: address, name, password } = parsed.data;
  const passwordHash = await hashPassword(password);
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, address));

  if (existing) {
    await db.update(users).set({ role: 'admin', name, passwordHash }).where(eq(users.id, existing.id));
    console.log(`Updated ${address}: now an admin, with the new password.`);
  } else {
    await db.insert(users).values({ email: address, name, passwordHash, role: 'admin' });
    console.log(`Created admin ${address}.`);
  }
}

try {
  await main();
} finally {
  await pool.end();
}
