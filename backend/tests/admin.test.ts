import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/index.js';
import { agentRuns, messages, supportTickets, type User } from '../src/db/schema.js';
import { api, as, createConversation, createOrder, createProduct, createUser, hoursAgo, resetDb } from './helpers.js';

let admin: User;
let alice: User;
let bob: User;

beforeEach(async () => {
  await resetDb();
  [admin, alice, bob] = await Promise.all([
    createUser({ role: 'admin' }),
    createUser({ name: 'Alice Archer', email: 'alice@test.example' }),
    createUser({ name: 'Bob Baker', email: 'bob@test.example' }),
  ]);
});

async function seedConversation(user: User) {
  const conversation = await createConversation(user);
  await db.insert(messages).values({ conversationId: conversation.id, role: 'user', content: 'Where is my order?', createdAt: hoursAgo(2) });
  const [reply] = await db
    .insert(messages)
    .values({
      conversationId: conversation.id,
      role: 'assistant',
      content: 'It is in transit.',
      metadata: { intent: 'ORDER_TRACKING', toolsUsed: ['track_shipment'], usage: { promptTokens: 900, completionTokens: 100 }, latencyMs: 1500, sources: [{ documentId: 'd1', filename: 'shipping.pdf' }] },
      createdAt: hoursAgo(1),
    })
    .returning();
  return { conversation, reply: reply! };
}

describe('admin API', () => {
  it('is closed to customers and anonymous callers', async () => {
    for (const path of ['/conversations', '/customers', '/metrics', `/customers/${alice.id}`]) {
      expect((await api().get(`/api/admin${path}`).set(as(alice))).status, path).toBe(403);
      expect((await api().get(`/api/admin${path}`)).status, path).toBe(401);
    }
  });

  it('lists all conversations and shows a full transcript with agent metadata', async () => {
    const { conversation } = await seedConversation(alice);
    await seedConversation(bob);

    const list = await api().get('/api/admin/conversations').set(as(admin));
    expect(list.body.pagination.total).toBe(2);
    expect(list.body.data[0]).toMatchObject({ messageCount: 2 });
    expect(list.body.data[0].customer).toHaveProperty('email');

    const filtered = await api().get(`/api/admin/conversations?userId=${alice.id}`).set(as(admin));
    expect(filtered.body.data.map((c: { id: string }) => c.id)).toEqual([conversation.id]);

    const detail = await api().get(`/api/admin/conversations/${conversation.id}`).set(as(admin));
    expect(detail.body.data.customer.email).toBe('alice@test.example');
    expect(detail.body.data.messages).toHaveLength(2);
    expect(detail.body.data.messages[1].metadata).toMatchObject({ intent: 'ORDER_TRACKING', latencyMs: 1500 });
  });

  it('shows customers their own transcript without internal agent metadata', async () => {
    const { conversation } = await seedConversation(alice);

    const own = await api().get(`/api/conversations/${conversation.id}/messages`).set(as(alice));
    expect(own.status).toBe(200);
    expect(own.body.data.messages[1].metadata).toEqual({ sources: [{ documentId: 'd1', filename: 'shipping.pdf' }] });

    const list = await api().get('/api/conversations').set(as(alice));
    expect(list.body.data[0]).toMatchObject({ id: conversation.id, lastMessage: 'It is in transit.' });

    expect((await api().get(`/api/conversations/${conversation.id}/messages`).set(as(bob))).status).toBe(404);
    expect((await api().get('/api/conversations/not-a-uuid/messages').set(as(alice))).status).toBe(400);
  });

  it('lists and searches customers with order totals', async () => {
    const product = await createProduct({ price: 20 });
    await createOrder({ user: alice, product, quantity: 2 });
    await createOrder({ user: alice, product, quantity: 1, status: 'cancelled' });

    const all = await api().get('/api/admin/customers').set(as(admin));
    expect(all.body.data.map((c: { name: string }) => c.name)).toEqual(['Alice Archer', 'Bob Baker']); // admins excluded
    expect(all.body.data[0]).toMatchObject({ orderCount: 2, totalSpent: 40, openTickets: 0 });
    expect(all.body.data[0]).not.toHaveProperty('passwordHash');

    const search = await api().get('/api/admin/customers?search=bob').set(as(admin));
    expect(search.body.data.map((c: { email: string }) => c.email)).toEqual(['bob@test.example']);

    // LIKE wildcards in the search text are matched literally.
    expect((await api().get('/api/admin/customers?search=%25').set(as(admin))).body.data).toEqual([]);

    const detail = await api().get(`/api/admin/customers/${alice.id}`).set(as(admin));
    expect(detail.body.data.orders).toHaveLength(2);
    expect(detail.body.data).not.toHaveProperty('passwordHash');
  });

  it('computes support and agent metrics', async () => {
    const { conversation, reply } = await seedConversation(alice);
    await db.insert(agentRuns).values([
      { conversationId: conversation.id, messageId: reply.id, intent: 'ORDER_TRACKING', promptTokens: 900, completionTokens: 100, latencyMs: 1000 },
      { conversationId: conversation.id, intent: 'FAQ', promptTokens: 500, completionTokens: 50, latencyMs: 3000 },
      { conversationId: conversation.id, intent: 'HUMAN_ESCALATION', latencyMs: 2000, escalated: true },
      { conversationId: conversation.id, intent: 'FAQ', latencyMs: 2000, error: 'timeout' },
    ]);
    await db.insert(supportTickets).values([
      { userId: alice.id, issue: 'Open issue', status: 'open', priority: 'high' },
      { userId: alice.id, issue: 'Resolved issue', status: 'resolved', createdAt: hoursAgo(10), resolvedAt: hoursAgo(4) },
    ]);

    const response = await api().get('/api/admin/metrics?days=7').set(as(admin));
    expect(response.status).toBe(200);
    const { tickets, conversations, agent } = response.body.data;

    expect(tickets).toMatchObject({ total: 2, unresolved: 1, resolved: 1, resolutionRate: 0.5, avgResolutionHours: 6 });
    expect(tickets.byPriority).toMatchObject({ high: 1, medium: 1 });
    expect(conversations).toMatchObject({ total: 1, escalated: 0, escalationRate: 0 });
    expect(agent).toMatchObject({ runs: 4, avgLatencyMs: 2000, totalTokens: 1550, errorRate: 0.25, escalationRate: 0.25 });
    expect(agent.intents[0]).toEqual({ intent: 'FAQ', count: 2 });
    expect(agent.daily).toHaveLength(1);
    expect(agent.daily[0]).toMatchObject({ runs: 4, tokens: 1550 });
  });

  it('returns zeros, not errors, when there is no data yet', async () => {
    const response = await api().get('/api/admin/metrics').set(as(admin));
    expect(response.status).toBe(200);
    expect(response.body.data.agent).toMatchObject({ runs: 0, avgLatencyMs: null, totalTokens: 0, errorRate: 0, intents: [], daily: [] });
    expect(response.body.data.tickets).toMatchObject({ total: 0, resolutionRate: 0, avgResolutionHours: null });
  });
});
