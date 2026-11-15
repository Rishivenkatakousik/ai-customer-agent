import { beforeEach, describe, expect, it } from 'vitest';
import type { Product, User } from '../src/db/schema.js';
import { api, as, createOrder, createProduct, createUser, daysAgo, idempotencyKey, resetDb } from './helpers.js';

let alice: User;
let bob: User;
let admin: User;
let product: Product;

beforeEach(async () => {
  await resetDb();
  [alice, bob, admin] = await Promise.all([createUser(), createUser(), createUser({ role: 'admin' })]);
  product = await createProduct({ price: 50 });
});

const delivered = (user: User, deliveredDaysAgo = 3) =>
  createOrder({ user, product, status: 'delivered', shipment: 'delivered', placedAt: daysAgo(deliveredDaysAgo + 4), deliveredAt: daysAgo(deliveredDaysAgo) });

const requestRefund = (user: User, body: Record<string, unknown>) =>
  api().post('/api/refunds').set(as(user)).set('Idempotency-Key', idempotencyKey()).send(body);

describe('POST /api/refunds', () => {
  it('opens a pending refund for the full amount by default', async () => {
    const order = await delivered(alice);
    const response = await requestRefund(alice, { orderId: order.id, reason: 'Stopped working' });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ orderId: order.id, userId: alice.id, amount: 100, status: 'pending' });
    expect(response.body.data.id).toBeGreaterThanOrEqual(5001);
  });

  it('accepts a partial amount but not more than the order total', async () => {
    const order = await delivered(alice);

    const tooMuch = await requestRefund(alice, { orderId: order.id, reason: 'Too much', amount: 100.01 });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.error.code).toBe('REFUND_EXCEEDS_TOTAL');

    const partial = await requestRefund(alice, { orderId: order.id, reason: 'One item faulty', amount: 49.99 });
    expect(partial.status).toBe(201);
    expect(partial.body.data.amount).toBe(49.99);
  });

  it('refuses a second refund for the same order, even when requested simultaneously', async () => {
    const order = await delivered(alice);
    const responses = await Promise.all([
      requestRefund(alice, { orderId: order.id, reason: 'First request' }),
      requestRefund(alice, { orderId: order.id, reason: 'Second request' }),
    ]);

    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(responses.find((r) => r.status === 409)!.body.error.code).toBe('REFUND_ALREADY_EXISTS');
  });

  it('refuses orders that are not delivered or are past the refund window', async () => {
    const pending = await createOrder({ user: alice, product });
    const old = await delivered(alice, 45);

    const notDelivered = await requestRefund(alice, { orderId: pending.id, reason: 'Changed my mind' });
    expect(notDelivered.status).toBe(409);
    expect(notDelivered.body.error.details.code).toBe('NOT_DELIVERED');

    const expired = await requestRefund(alice, { orderId: old.id, reason: 'Changed my mind' });
    expect(expired.status).toBe(409);
    expect(expired.body.error.details.code).toBe('WINDOW_EXPIRED');
  });

  it('cannot be requested for another customer’s order', async () => {
    const bobsOrder = await delivered(bob);
    const response = await requestRefund(alice, { orderId: bobsOrder.id, reason: 'Not mine' });
    expect(response.status).toBe(404);
  });

  it('validates the body and requires an Idempotency-Key', async () => {
    const order = await delivered(alice);

    const invalid = await requestRefund(alice, { orderId: 'abc', reason: '', amount: 1.234 });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(['amount', 'orderId', 'reason']);

    const noKey = await api().post('/api/refunds').set(as(alice)).send({ orderId: order.id, reason: 'No key' });
    expect(noKey.status).toBe(400);
    expect(noKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

describe('reading and reviewing refunds', () => {
  it('shows customers only their own refunds', async () => {
    const order = await delivered(alice);
    const created = await requestRefund(alice, { orderId: order.id, reason: 'Stopped working' });
    const refundId = created.body.data.id as number;

    expect((await api().get(`/api/refunds/${refundId}`).set(as(alice))).status).toBe(200);
    expect((await api().get(`/api/refunds/${refundId}`).set(as(bob))).status).toBe(404);
    expect((await api().get('/api/refunds').set(as(bob))).body.data).toEqual([]);

    const byOrder = await api().get(`/api/refunds?orderId=${order.id}`).set(as(alice));
    expect(byOrder.body.data.map((r: { id: number }) => r.id)).toEqual([refundId]);
  });

  it('lets an admin move a refund through its allowed steps only', async () => {
    const order = await delivered(alice);
    const refundId = (await requestRefund(alice, { orderId: order.id, reason: 'Stopped working' })).body.data.id as number;
    const review = (user: User, status: string) => api().patch(`/api/admin/refunds/${refundId}`).set(as(user)).send({ status });

    expect((await review(alice, 'approved')).status).toBe(403);
    expect((await review(admin, 'processed')).status).toBe(409); // cannot skip approval
    expect((await review(admin, 'approved')).body.data.status).toBe('approved');
    expect((await review(admin, 'processed')).body.data.status).toBe('processed');
    expect((await review(admin, 'rejected')).status).toBe(409); // final
  });
});
