import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/index.js';
import { conversations, type User } from '../src/db/schema.js';
import { api, as, asAgentFor, createConversation, createUser, resetDb } from './helpers.js';

let alice: User;
let bob: User;
let admin: User;

beforeEach(async () => {
  await resetDb();
  [alice, bob, admin] = await Promise.all([createUser(), createUser(), createUser({ role: 'admin' })]);
});

const open = (user: User, issue: string, extra: Record<string, unknown> = {}) =>
  api().post('/api/tickets').set(as(user)).send({ issue, ...extra });

describe('tickets', () => {
  it('lets a customer open a ticket with sensible defaults', async () => {
    const response = await open(alice, 'My parcel arrived damaged');
    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ userId: alice.id, priority: 'medium', status: 'open', source: 'manual' });
    expect(response.body.data.id).toBeGreaterThanOrEqual(3001);
  });

  it('shows customers their own tickets and admins everyone’s', async () => {
    await open(alice, 'Alice has a problem');
    const bobs = (await open(bob, 'Bob has a problem', { priority: 'urgent' })).body.data;

    const aliceList = await api().get('/api/tickets').set(as(alice));
    expect(aliceList.body.data.map((t: { issue: string }) => t.issue)).toEqual(['Alice has a problem']);

    const adminList = await api().get('/api/tickets').set(as(admin));
    expect(adminList.body.pagination.total).toBe(2);
    expect(adminList.body.data[0].customer).toHaveProperty('email');

    const urgent = await api().get('/api/tickets?priority=urgent').set(as(admin));
    expect(urgent.body.data.map((t: { id: number }) => t.id)).toEqual([bobs.id]);

    expect((await api().get(`/api/tickets/${bobs.id}`).set(as(alice))).status).toBe(404);
    expect((await api().get(`/api/tickets/${bobs.id}`).set(as(admin))).status).toBe(200);
  });

  it('only lets admins update a ticket, and tracks when it was resolved', async () => {
    const ticket = (await open(alice, 'Please fix my order')).body.data;
    const update = (user: User, body: Record<string, unknown>) => api().patch(`/api/tickets/${ticket.id}`).set(as(user)).send(body);

    expect((await update(alice, { status: 'resolved' })).status).toBe(403);
    expect((await update(admin, {})).status).toBe(400);

    const inProgress = await update(admin, { status: 'in_progress', priority: 'high' });
    expect(inProgress.body.data).toMatchObject({ status: 'in_progress', priority: 'high', resolvedAt: null });

    const resolved = await update(admin, { status: 'resolved' });
    expect(resolved.body.data.resolvedAt).not.toBeNull();

    const unresolvedOnly = await api().get('/api/tickets?unresolved=true').set(as(admin));
    expect(unresolvedOnly.body.data).toEqual([]);

    const reopened = await update(admin, { status: 'open' });
    expect(reopened.body.data.resolvedAt).toBeNull();
  });

  it('hands an escalated conversation back to the AI when its ticket is resolved', async () => {
    const conversation = await createConversation(alice);
    await api().post(`/internal/v1/conversations/${conversation.id}/escalate`).set(asAgentFor(alice)).send({});
    const ticket = (await open(alice, 'I need a human', { conversationId: conversation.id })).body.data;

    const statusNow = async () => (await db.select().from(conversations).where(eq(conversations.id, conversation.id)))[0]!.status;
    expect(await statusNow()).toBe('escalated');

    await api().patch(`/api/tickets/${ticket.id}`).set(as(admin)).send({ status: 'resolved' });
    expect(await statusNow()).toBe('active');
  });

  it('cannot attach a ticket to someone else’s conversation', async () => {
    const bobsConversation = await createConversation(bob);
    const response = await open(alice, 'Sneaky ticket', { conversationId: bobsConversation.id });
    expect(response.status).toBe(404);
  });
});
