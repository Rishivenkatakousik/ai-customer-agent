import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/index.js';
import { auditLogs, knowledgeDocuments, orders, type Product, type User } from '../src/db/schema.js';
import { api, as, asAgentFor, createConversation, createOrder, createProduct, createUser, idempotencyKey, resetDb, serviceOnly } from './helpers.js';

let alice: User;
let bob: User;
let admin: User;
let product: Product;

beforeEach(async () => {
  await resetDb();
  [alice, bob, admin] = await Promise.all([createUser(), createUser(), createUser({ role: 'admin' })]);
  product = await createProduct({ price: 30 });
});

describe('internal API credentials', () => {
  it('needs the service token', async () => {
    const none = await api().get('/internal/v1/orders');
    expect(none.status).toBe(401);
    expect(none.body.error.code).toBe('INVALID_SERVICE_TOKEN');

    const wrong = await api().get('/internal/v1/orders').set('X-Service-Token', 'not-the-token');
    expect(wrong.status).toBe(401);
  });

  it('needs a delegated user token as well for customer routes', async () => {
    const response = await api().get('/internal/v1/orders').set(serviceOnly());
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe('DELEGATION_REQUIRED');
  });

  it('does not accept a normal session token in place of a delegated one, or the reverse', async () => {
    const sessionAsDelegation = await api().get('/internal/v1/orders').set(serviceOnly()).set(as(alice));
    expect(sessionAsDelegation.status).toBe(401);

    const { Authorization } = asAgentFor(alice);
    const delegationAsSession = await api().get('/api/orders').set('Authorization', Authorization);
    expect(delegationAsSession.status).toBe(401);
  });

  it('a session alone (even an admin’s) cannot reach internal routes', async () => {
    expect((await api().get('/internal/v1/orders').set(as(admin))).status).toBe(401);
  });
});

describe('agent acting for a customer', () => {
  it('sees only that customer’s orders', async () => {
    const mine = await createOrder({ user: alice, product });
    const bobs = await createOrder({ user: bob, product });

    const list = await api().get('/internal/v1/orders').set(asAgentFor(alice));
    expect(list.body.data.map((o: { id: number }) => o.id)).toEqual([mine.id]);

    expect((await api().get(`/internal/v1/orders/${mine.id}`).set(asAgentFor(alice))).status).toBe(200);
    for (const path of ['', '/tracking', '/cancellation-eligibility']) {
      expect((await api().get(`/internal/v1/orders/${bobs.id}${path}`).set(asAgentFor(alice))).status, path).toBe(404);
    }
  });

  it('never gets admin powers, even when the customer it acts for is an admin', async () => {
    const bobs = await createOrder({ user: bob, product });
    const response = await api().get(`/internal/v1/orders/${bobs.id}`).set(asAgentFor(admin));
    expect(response.status).toBe(404);
  });

  it('cancels with an idempotency key and is recorded in the audit log as the agent', async () => {
    const conversation = await createConversation(alice);
    const order = await createOrder({ user: alice, product });
    const key = `${conversation.id}:${order.id}:cancel`;
    const cancel = () =>
      api().post(`/internal/v1/orders/${order.id}/cancel`).set(asAgentFor(alice, conversation.id)).set('Idempotency-Key', key).send({ reason: 'Customer confirmed in chat' });

    const first = await cancel();
    const retry = await cancel();
    expect(first.status).toBe(200);
    expect(retry.body).toEqual(first.body);

    const audit = await db.select().from(auditLogs).where(eq(auditLogs.action, 'order.cancel'));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorType: 'agent', actorId: alice.id });
    expect(audit[0]!.payload).toMatchObject({ conversationId: conversation.id });
  });

  it('cannot cancel another customer’s order', async () => {
    const bobs = await createOrder({ user: bob, product });
    const response = await api().post(`/internal/v1/orders/${bobs.id}/cancel`).set(asAgentFor(alice)).set('Idempotency-Key', idempotencyKey()).send({});
    expect(response.status).toBe(404);
    expect((await db.select().from(orders).where(eq(orders.id, bobs.id)))[0]!.status).toBe('pending');
  });

  it('creates tickets marked as agent-created and linked to the conversation in its token', async () => {
    const conversation = await createConversation(alice);
    const response = await api()
      .post('/internal/v1/tickets')
      .set(asAgentFor(alice, conversation.id))
      .send({ issue: 'Customer reports a double charge', priority: 'high' });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ userId: alice.id, source: 'agent', priority: 'high', conversationId: conversation.id });
  });

  it('escalates the customer’s own conversation only', async () => {
    const mine = await createConversation(alice);
    const bobs = await createConversation(bob);
    const other = await createConversation(alice);

    const escalated = await api().post(`/internal/v1/conversations/${mine.id}/escalate`).set(asAgentFor(alice, mine.id)).send({ reason: 'Customer is upset' });
    expect(escalated.body.data.status).toBe('escalated');

    expect((await api().post(`/internal/v1/conversations/${bobs.id}/escalate`).set(asAgentFor(alice)).send({})).status).toBe(404);
    // A token scoped to one conversation cannot act on another, even one the same customer owns.
    expect((await api().post(`/internal/v1/conversations/${other.id}/escalate`).set(asAgentFor(alice, mine.id)).send({})).status).toBe(404);
  });

  it('can read the catalogue for product questions', async () => {
    const response = await api().get(`/internal/v1/products?search=${encodeURIComponent(product.name)}`).set(asAgentFor(alice));
    expect(response.body.data.map((p: { id: number }) => p.id)).toEqual([product.id]);
  });
});

describe('ingestion status callback', () => {
  it('updates a document with the service token alone', async () => {
    const [document] = await db
      .insert(knowledgeDocuments)
      .values({ filename: 'policy.txt', documentType: 'txt', mimeType: 'text/plain', storagePath: 'x.txt', sizeBytes: 10 })
      .returning();
    const report = (body: Record<string, unknown>) =>
      api().patch(`/internal/v1/knowledge/documents/${document!.id}/status`).set(serviceOnly()).send(body);

    expect((await report({ status: 'ready', chunkCount: 12 })).body.data).toMatchObject({ processingStatus: 'ready', chunkCount: 12, error: null });
    expect((await report({ status: 'failed', error: 'Could not parse file' })).body.data).toMatchObject({ processingStatus: 'failed', error: 'Could not parse file' });
    expect((await report({ status: 'done' })).status).toBe(400);
  });
});
