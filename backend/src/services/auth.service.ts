import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { users, type User } from '../db/schema.js';
import { ConflictError, NotFoundError, UnauthorizedError } from '../utils/errors.js';
import { hashPassword, verifyAgainstDummy, verifyPassword } from '../utils/password.js';
import type { LoginInput, RegisterInput } from '../validators/auth.js';

export type PublicUser = Omit<User, 'passwordHash'>;

export function toPublicUser(user: User): PublicUser {
  const { passwordHash: _passwordHash, ...rest } = user;
  return rest;
}

/** Self-registration always creates a customer; admins are created by the seed script. */
export async function register(input: RegisterInput): Promise<PublicUser> {
  const passwordHash = await hashPassword(input.password);
  const [user] = await db
    .insert(users)
    .values({ name: input.name, email: input.email, passwordHash, role: 'customer' })
    .onConflictDoNothing({ target: users.email })
    .returning();

  if (!user) throw new ConflictError('EMAIL_TAKEN', 'An account with this email already exists');
  return toPublicUser(user);
}

export async function login(input: LoginInput): Promise<PublicUser> {
  const [user] = await db.select().from(users).where(eq(users.email, input.email));

  if (!user) {
    await verifyAgainstDummy(input.password);
    throw new UnauthorizedError('INVALID_CREDENTIALS', 'Incorrect email or password');
  }
  if (!(await verifyPassword(user.passwordHash, input.password))) {
    throw new UnauthorizedError('INVALID_CREDENTIALS', 'Incorrect email or password');
  }
  return toPublicUser(user);
}

export async function getUser(userId: number): Promise<PublicUser> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new NotFoundError('User');
  return toPublicUser(user);
}
