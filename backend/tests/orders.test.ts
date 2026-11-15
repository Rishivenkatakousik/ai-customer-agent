import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/index.js';
import { auditLogs, orders, products, refundRequests, shipments, type Product, type User } from '../src/db/schema.js';
import { api, as, createOrder, createProduct, createUser, daysAgo, hoursAgo, idempotencyKey, resetDb } from './helpers.js';

let alice: User;
let bob: User;
let admin: User;
let product: Product;

beforeEach(async () => {
  await resetDb();
  [alice, bob, admin] = await Promise.all([createUser(), createUser(), createUser({ role: 'admin' })]);
  product = await createProduct({ price: 40, stock: 10 });
});

const stockOf = async (id: number) => (await db.select().from(products).where(eq(products.id, id)))[0]!.stock;
const statusOf = async (id: number) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!.status;
const refundsFor = (orderId: number) => db.select().from(refundRequests).where(eq(refundRequests.orderId, orderId));

describe('reading orders', () => {
  it('lists only the caller’s own orders, with their items', async () => {
    const mine = await createOrder({ user: alice, product });
    await createOrder({ user: bob, product });

    const response = await api().get('/api/orders').set(as(alice));
    expect(response.status).toBe(200);
    expect(response.body.pagination.total).toBe(1);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0]).toMatchObject({
      id: mine.id,
      totalAmount: 80,
      items: [{ productId: product.id, name: product.name, quantity: 2, unitPrice: 40 }],
    });
  });

  it('filters by status and rejects an unknown status', async () => {
    await createOrder({ user: alice, product, status: 'delivered' });
    await createOrder({ user: alice, product, status: 'pending' });

    const delivered = await api().get('/api/orders?status=delivered').set(as(alice));
    expect(delivered.body.data.map((o: { status: string }) => o.status)).toEqual(['delivered']);

    const bad = await api().get('/api/orders?status=lost').set(as(alice));
    expect(bad.status).toBe(400);
  });

  it('answers 404, not 403, for another customer’s order on every order route', async () => {
    const bobsOrder = await createOrder({ user: bob, product });
    const paths = ['', '/tracking', '/cancellation-eligibility'];

    for (const path of paths) {
      const response = await api().get(`/api/orders/${bobsOrder.id}${path}`).set(as(alice));
      expect(response.status, path).toBe(404);
      expect(response.body.error.code).toBe('NOT_FOUND');
    }
    // Indistinguishable from an order that does not exist at all.
    const missing = await api().get('/api/orders/999999').set(as(alice));
    expect(missing.status).toBe(404);
    expect(missing.body.error.message).toBe('Order not found');
  });

  it('lets an admin read any order', async () => {
    const bobsOrder = await createOrder({ user: bob, product });
    const response = await api().get(`/api/orders/${bobsOrder.id}`).set(as(admin));
    expect(response.status).toBe(200);
  });

  it('requires a session and a well-formed id', async () => {
    expect((await api().get('/api/orders')).status).toBe(401);

    for (const id of ['abc', '0', '-5', '1.5', '99999999999']) {
      const response = await api().get(`/api/orders/${id}`).set(as(alice));
      expect(response.status, id).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('returns tracking with a plain-language summary', async () => {
    const shipped = await createOrder({ user: alice, product, status: 'shipped', shipment: 'in_transit', placedAt: daysAgo(3) });
    const pending = await createOrder({ user: alice, product });

    const tracked = await api().get(`/api/orders/${shipped.id}/tracking`).set(as(alice));
    expect(tracked.body.data).toMatchObject({
      orderId: shipped.id,
      orderStatus: 'shipped',
      shipment: { carrier: 'UPS', trackingNumber: `TRACK${shipped.id}`, status: 'in_transit' },
    });
    expect(tracked.body.data.summary).toMatch(/in transit with UPS/);

    const untracked = await api().get(`/api/orders/${pending.id}/tracking`).set(as(alice));
    expect(untracked.body.data.shipment).toBeNull();
    expect(untracked.body.data.summary).toMatch(/has not shipped yet/);
  });
});

describe('cancellation eligibility', () => {
  it('explains why an order can or cannot be cancelled', async () => {
    const fresh = await createOrder({ user: alice, product });
    const shipped = await createOrder({ user: alice, product, status: 'shipped', shipment: 'in_transit' });
    const stale = await createOrder({ user: alice, product, status: 'processing', placedAt: daysAgo(5) });

    const check = async (id: number) => (await api().get(`/api/orders/${id}/cancellation-eligibility`).set(as(alice))).body.data;

    expect(await check(fresh.id)).toMatchObject({ eligible: true, code: 'ELIGIBLE', refundAmount: 80 });
    expect(await check(shipped.id)).toMatchObject({ eligible: false, code: 'ALREADY_SHIPPED' });
    expect(await check(stale.id)).toMatchObject({ eligible: false, code: 'WINDOW_EXPIRED' });
  });
});

describe('POST /api/orders/:id/cancel', () => {
  it('requires an Idempotency-Key', async () => {
    const order = await createOrder({ user: alice, product });
    const response = await api().post(`/api/orders/${order.id}/cancel`).set(as(alice)).send({});
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(await statusOf(order.id)).toBe('pending');
  });

  it('cancels the order, restocks, voids the label, opens the refund and writes an audit record', async () => {
    const order = await createOrder({ user: alice, product, quantity: 3, status: 'processing', shipment: 'label_created', placedAt: hoursAgo(5) });
    expect(await stockOf(product.id)).toBe(10);

    const response = await api()
      .post(`/api/orders/${order.id}/cancel`)
      .set(as(alice))
      .set('Idempotency-Key', idempotencyKey())
      .send({ reason: 'Ordered the wrong size' });

    expect(response.status).toBe(200);
    expect(response.body.data.order).toMatchObject({ id: order.id, status: 'cancelled' });
    expect(response.body.data.refund).toMatchObject({ orderId: order.id, amount: 120, status: 'approved' });

    expect(await stockOf(product.id)).toBe(13);
    const [shipment] = await db.select().from(shipments).where(eq(shipments.orderId, order.id));
    expect(shipment!.status).toBe('cancelled');

    const audit = await db.select().from(auditLogs).where(eq(auditLogs.action, 'order.cancel'));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorType: 'user', actorId: alice.id, entity: 'order', entityId: String(order.id) });
    expect(audit[0]!.payload).toMatchObject({ reason: 'Ordered the wrong size', previousStatus: 'processing' });
    expect(audit[0]!.requestId).toBe(response.headers['x-request-id']);
  });

  it('replays the stored response for a repeated key instead of cancelling twice', async () => {
    const order = await createOrder({ user: alice, product });
    const key = idempotencyKey();
    const cancel = () => api().post(`/api/orders/${order.id}/cancel`).set(as(alice)).set('Idempotency-Key', key).send({});

    const first = await cancel();
    const second = await cancel();

    expect(first.status).toBe(200);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(second.status).toBe(200);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);

    expect(await refundsFor(order.id)).toHaveLength(1);
    expect(await stockOf(product.id)).toBe(12); // restocked once, not twice
  });

  it('refuses a second cancellation made with a different key', async () => {
    const order = await createOrder({ user: alice, product });
    const cancel = () => api().post(`/api/orders/${order.id}/cancel`).set(as(alice)).set('Idempotency-Key', idempotencyKey()).send({});

    expect((await cancel()).status).toBe(200);
    const again = await cancel();
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: 'ORDER_NOT_CANCELLABLE', details: { code: 'ALREADY_CANCELLED' } });
    expect(await refundsFor(order.id)).toHaveLength(1);
  });

  it('lets exactly one of several simultaneous cancellations through', async () => {
    const order = await createOrder({ user: alice, product });
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        api().post(`/api/orders/${order.id}/cancel`).set(as(alice)).set('Idempotency-Key', idempotencyKey()).send({}),
      ),
    );

    expect(responses.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect(await refundsFor(order.id)).toHaveLength(1);
    expect(await stockOf(product.id)).toBe(12);
  });

  it('refuses orders that have shipped or are past the window, and changes nothing', async () => {
    const shipped = await createOrder({ user: alice, product, status: 'shipped', shipment: 'in_transit' });
    const stale = await createOrder({ user: alice, product, status: 'processing', placedAt: daysAgo(5) });

    for (const [order, code] of [[shipped, 'ALREADY_SHIPPED'], [stale, 'WINDOW_EXPIRED']] as const) {
      const response = await api().post(`/api/orders/${order.id}/cancel`).set(as(alice)).set('Idempotency-Key', idempotencyKey()).send({});
      expect(response.status).toBe(409);
      expect(response.body.error.details.code).toBe(code);
      expect(await statusOf(order.id)).toBe(order.status);
      expect(await refundsFor(order.id)).toHaveLength(0);
    }
    expect(await stockOf(product.id)).toBe(10);
  });

  it('cannot cancel another customer’s order', async () => {
    const bobsOrder = await createOrder({ user: bob, product });
    const response = await api().post(`/api/orders/${bobsOrder.id}/cancel`).set(as(alice)).set('Idempotency-Key', idempotencyKey()).send({});
    expect(response.status).toBe(404);
    expect(await statusOf(bobsOrder.id)).toBe('pending');
  });
});
