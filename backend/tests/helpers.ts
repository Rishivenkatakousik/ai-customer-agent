import { sql } from 'drizzle-orm';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { db } from '../src/db/index.js';
import {
  conversations,
  orderItems,
  orders,
  products,
  shipments,
  users,
  type Order,
  type Product,
  type Shipment,
  type User,
} from '../src/db/schema.js';
import { signAccessToken, signDelegationToken } from '../src/utils/jwt.js';
import { hashPassword } from '../src/utils/password.js';

export const app = createApp();
export const api = () => request(app);

const HOUR = 60 * 60 * 1000;
export const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR);
export const daysAgo = (days: number) => hoursAgo(days * 24);

/** Empties every table and restarts id sequences, so each test starts from nothing. */
export async function resetDb() {
  await db.execute(
    sql`TRUNCATE users, products, knowledge_documents, audit_logs, idempotency_keys RESTART IDENTITY CASCADE`,
  );
}

// ---- Factories ----------------------------------------------------------------

export const TEST_PASSWORD = 'Password123!';
let passwordHash: Promise<string> | undefined;
let sequence = 0;

export async function createUser(overrides: Partial<Pick<User, 'name' | 'email' | 'role'>> = {}): Promise<User> {
  passwordHash ??= hashPassword(TEST_PASSWORD);
  sequence += 1;
  const [user] = await db
    .insert(users)
    .values({
      name: overrides.name ?? `Test User ${sequence}`,
      email: overrides.email ?? `user${sequence}@test.example`,
      role: overrides.role ?? 'customer',
      passwordHash: await passwordHash,
    })
    .returning();
  return user!;
}

export async function createProduct(overrides: Partial<Pick<Product, 'name' | 'price' | 'stock'>> = {}): Promise<Product> {
  sequence += 1;
  const [product] = await db
    .insert(products)
    .values({
      name: overrides.name ?? `Product ${sequence}`,
      description: 'A test product',
      price: overrides.price ?? 25,
      stock: overrides.stock ?? 10,
    })
    .returning();
  return product!;
}

export async function createOrder(input: {
  user: User;
  product: Product;
  quantity?: number;
  status?: Order['status'];
  placedAt?: Date;
  shipment?: Shipment['status'];
  deliveredAt?: Date;
}): Promise<Order> {
  const quantity = input.quantity ?? 2;
  const placedAt = input.placedAt ?? hoursAgo(1);
  const [order] = await db
    .insert(orders)
    .values({
      userId: input.user.id,
      status: input.status ?? 'pending',
      totalAmount: input.product.price * quantity,
      shippingAddress: '1 Test Street, Testville, TS 00000',
      createdAt: placedAt,
      updatedAt: input.deliveredAt ?? placedAt,
    })
    .returning();

  await db.insert(orderItems).values({ orderId: order!.id, productId: input.product.id, quantity, unitPrice: input.product.price });

  if (input.shipment) {
    await db.insert(shipments).values({
      orderId: order!.id,
      carrier: 'UPS',
      trackingNumber: `TRACK${order!.id}`,
      status: input.shipment,
      deliveredAt: input.deliveredAt ?? null,
      events: [{ status: 'label_created', description: 'Shipping label created', location: null, timestamp: placedAt.toISOString() }],
    });
  }
  return order!;
}

export async function createConversation(user: User) {
  const [conversation] = await db.insert(conversations).values({ userId: user.id }).returning();
  return conversation!;
}

// ---- Credentials -----------------------------------------------------------------

/** Session header for a user, as a browser or script would send it. */
export const as = (user: User) => ({ Authorization: `Bearer ${signAccessToken(user).token}` });

/** Headers the AI service sends when acting for a customer. */
export const asAgentFor = (user: User, conversationId?: string) => ({
  'X-Service-Token': env.SERVICE_TOKEN,
  Authorization: `Bearer ${signDelegationToken({ userId: user.id, ...(conversationId ? { conversationId } : {}) })}`,
});

export const serviceOnly = () => ({ 'X-Service-Token': env.SERVICE_TOKEN });

let keyCounter = 0;
export const idempotencyKey = () => `test-key-${Date.now()}-${(keyCounter += 1)}`;
