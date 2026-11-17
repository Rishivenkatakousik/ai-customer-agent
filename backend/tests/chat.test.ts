import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/db/index.js';
import { agentRuns, conversations, messages, type User } from '../src/db/schema.js';
import * as aiService from '../src/services/ai.service.js';
import { verifyDelegationToken } from '../src/utils/jwt.js';
import { api, as, createConversation, createUser, resetDb } from './helpers.js';

// The Python AI service is replaced by a scripted event stream.
vi.mock('../src/services/ai.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof aiService>()),
  streamAgent: vi.fn(),
}));
const streamAgent = vi.mocked(aiService.streamAgent);

type Script = (aiService.AgentEvent | Error | (() => Promise<void>))[];

/** Makes the next agent call emit these events (an Error is thrown, a function is run mid-stream). */
function agentReplies(...scripts: Script[]) {
  streamAgent.mockReset();
  for (const script of scripts) {
    streamAgent.mockImplementationOnce(async function* () {
      for (const step of script) {
        if (step instanceof Error) throw step;
        if (typeof step === 'function') await step();
        else yield step;
      }
    });
  }
}

const done = (overrides: Record<string, unknown> = {}): aiService.AgentEvent => ({
  event: 'done',
  data: {
    conversation_id: 'ignored',
    message: 'Order #1004 is in transit with UPS.',
    awaiting_approval: false,
    interrupt: null,
    intent: 'ORDER_TRACKING',
    confidence: 0.97,
    tools_used: ['get_order_details', 'track_shipment'],
    sources: [],
    escalated: false,
    ticket_id: null,
    usage: { prompt_tokens: 1200, completion_tokens: 80 },
    latency_ms: 1840,
    error: null,
    ...overrides,
  },
});

const approvalRequest = {
  type: 'cancel_order',
  order_id: 1001,
  items: ['1 x StudioCast USB Microphone'],
  refund_amount: 109,
  summary: "I can cancel order #1001 (1 x StudioCast USB Microphone). You'll be refunded $109.00. Would you like me to go ahead?",
};
const asksForApproval: Script = [
  { event: 'status', data: { message: 'Checking whether the order can be cancelled…' } },
  { event: 'interrupt', data: approvalRequest },
  done({ message: approvalRequest.summary, awaiting_approval: true, interrupt: approvalRequest, intent: 'ORDER_CANCELLATION', tools_used: ['get_order_details', 'check_cancellation'] }),
];

function parseSse(text: string) {
  return text
    .trim()
    .split('\n\n')
    .map((block) => {
      const [eventLine = '', dataLine = ''] = block.split('\n');
      return { event: eventLine.replace('event: ', ''), data: JSON.parse(dataLine.replace('data: ', '')) as Record<string, any> };
    });
}

const say = (user: User, body: Record<string, unknown>) => api().post('/api/chat').set(as(user)).send(body);
const decide = (user: User, conversationId: string, approved: boolean) =>
  api().post(`/api/chat/${conversationId}/resume`).set(as(user)).send({ approved });
const statusOf = async (id: string) => (await db.select().from(conversations).where(eq(conversations.id, id)))[0]!.status;
const transcript = (id: string) => db.select().from(messages).where(eq(messages.conversationId, id)).orderBy(asc(messages.createdAt));

let alice: User;
let bob: User;
let admin: User;

beforeEach(async () => {
  streamAgent.mockReset();
  await resetDb();
  [alice, bob, admin] = await Promise.all([createUser(), createUser(), createUser({ role: 'admin' })]);
});

describe('POST /api/chat', () => {
  it('starts a conversation, streams the reply and stores both sides of it', async () => {
    agentReplies([
      { event: 'status', data: { message: 'Looking up order #1004…' } },
      { event: 'token', data: { text: 'Order #1004 is in ' } },
      { event: 'token', data: { text: 'transit with UPS.' } },
      done(),
    ]);

    const response = await say(alice, { message: '  Where is order 1004?  ' });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-cache, no-transform');

    const events = parseSse(response.text);
    expect(events.map((e) => e.event)).toEqual(['conversation', 'status', 'token', 'token', 'done']);
    const conversationId = events[0]!.data.conversationId as string;
    expect(events[0]!.data).toMatchObject({ title: 'Where is order 1004?', status: 'active' });

    const saved = await transcript(conversationId);
    expect(saved.map((m) => [m.role, m.content])).toEqual([
      ['user', 'Where is order 1004?'],
      ['assistant', 'Order #1004 is in transit with UPS.'],
    ]);
    expect(events[0]!.data.userMessageId).toBe(saved[0]!.id);
    expect(saved[1]!.metadata).toEqual({
      intent: 'ORDER_TRACKING',
      confidence: 0.97,
      toolsUsed: ['get_order_details', 'track_shipment'],
      sources: [],
      usage: { promptTokens: 1200, completionTokens: 80 },
      latencyMs: 1840,
    });

    // The browser gets the reply and nothing about how it was produced.
    expect(events.at(-1)!.data).toEqual({
      messageId: saved[1]!.id,
      message: 'Order #1004 is in transit with UPS.',
      sources: [],
      awaitingApproval: false,
      conversationStatus: 'active',
      ticketId: null,
    });

    const runs = await db.select().from(agentRuns);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ conversationId, messageId: saved[1]!.id, intent: 'ORDER_TRACKING', promptTokens: 1200, completionTokens: 80, latencyMs: 1840, escalated: false, error: null });
  });

  it('calls the AI service with a token that is good for this customer and this conversation only', async () => {
    agentReplies([done()]);

    const events = parseSse((await say(alice, { message: 'hello' })).text);
    const conversationId = events[0]!.data.conversationId as string;

    expect(streamAgent).toHaveBeenCalledOnce();
    const [path, body, token] = streamAgent.mock.calls[0]!;
    expect(path).toBe('/agent/chat');
    expect(body).toEqual({ conversation_id: conversationId, message: 'hello' });
    expect(verifyDelegationToken(token)).toEqual({ userId: alice.id, conversationId });
    // It is not a login session: the public API rejects it.
    expect((await api().get('/api/orders').set('Authorization', `Bearer ${token}`)).status).toBe(401);
  });

  it('continues an existing conversation and passes citations through', async () => {
    const sources = [{ index: 1, documentId: 'doc-1', filename: 'refund-policy.pdf', page: 1, chunkIndex: 0 }];
    agentReplies([done()], [done({ message: 'Refunds are accepted within 30 days [1].', intent: 'FAQ', sources })]);

    const first = parseSse((await say(alice, { message: 'Where is order 1004?' })).text);
    const conversationId = first[0]!.data.conversationId as string;
    const second = parseSse((await say(alice, { conversationId, message: 'And what is the refund policy?' })).text);

    expect(second[0]!.data.conversationId).toBe(conversationId);
    expect(second.at(-1)!.data.sources).toEqual(sources);
    expect(await transcript(conversationId)).toHaveLength(4);
    expect(await db.$count(conversations)).toBe(1);

    // The customer's own transcript shows citations but not the agent's internals.
    const own = await api().get(`/api/conversations/${conversationId}/messages`).set(as(alice));
    expect(own.body.data.messages[3].metadata).toEqual({ sources });
    // The admin view has everything.
    const full = await api().get(`/api/admin/conversations/${conversationId}`).set(as(admin));
    expect(full.body.data.messages[3].metadata).toMatchObject({ intent: 'FAQ', latencyMs: 1840, usage: { promptTokens: 1200 } });
  });

  it('refuses bad requests with a normal JSON error before any streaming starts', async () => {
    const bobs = await createConversation(bob);

    const cases = [
      [await api().post('/api/chat').send({ message: 'hi' }), 401, 'UNAUTHORIZED'],
      [await say(alice, { message: '   ' }), 400, 'VALIDATION_ERROR'],
      [await say(alice, { message: 'x'.repeat(4001) }), 400, 'VALIDATION_ERROR'],
      [await say(alice, { conversationId: 'nope', message: 'hi' }), 400, 'VALIDATION_ERROR'],
      [await say(alice, { conversationId: bobs.id, message: 'hi' }), 404, 'NOT_FOUND'],
      [await say(alice, { conversationId: '00000000-0000-4000-8000-000000000000', message: 'hi' }), 404, 'NOT_FOUND'],
    ] as const;

    for (const [response, status, code] of cases) {
      expect(response.status).toBe(status);
      expect(response.headers['content-type']).toMatch(/application\/json/);
      expect(response.body.error.code).toBe(code);
    }
    expect(streamAgent).not.toHaveBeenCalled();
    expect(await db.$count(messages)).toBe(0);
  });

  it('tells the customer when the assistant is unavailable, and keeps their message', async () => {
    agentReplies([new aiService.AiServiceError('AI service is unreachable: ECONNREFUSED 127.0.0.1:8000')]);

    const events = parseSse((await say(alice, { message: 'Where is order 1004?' })).text);

    expect(events.map((e) => e.event)).toEqual(['conversation', 'error']);
    expect(events[1]!.data).toEqual({ code: 'AGENT_UNAVAILABLE', message: 'Our assistant is unavailable right now. Please try again in a moment.' });
    const conversationId = events[0]!.data.conversationId as string;
    expect((await transcript(conversationId)).map((m) => m.role)).toEqual(['user']);
    expect(await statusOf(conversationId)).toBe('active');

    const [run] = await db.select().from(agentRuns);
    expect(run!.error).toMatch(/unreachable/);
    expect(run!.messageId).toBeNull();
  });

  it('treats a stream that stops early, or reports an error, as a failed turn', async () => {
    agentReplies(
      [{ event: 'token', data: { text: 'Order #1004 is' } }],
      [{ event: 'status', data: { message: 'Thinking…' } }, { event: 'error', data: { code: 'AGENT_UNAVAILABLE', message: 'checkpoint database down' } }],
    );

    const cutOff = parseSse((await say(alice, { message: 'one' })).text);
    expect(cutOff.map((e) => e.event)).toEqual(['conversation', 'token', 'error']);

    const reported = parseSse((await say(alice, { message: 'two' })).text);
    expect(reported.at(-1)!.event).toBe('error');
    expect(reported.at(-1)!.data.message).not.toMatch(/checkpoint/); // internals are not passed on

    expect(await db.$count(agentRuns)).toBe(2);
    expect((await db.select().from(messages)).every((m) => m.role === 'user')).toBe(true);
  });

  it('records which tools malfunctioned during a turn', async () => {
    agentReplies([done({ tool_failures: ['get_order_details'] })]);

    const events = parseSse((await say(alice, { message: 'Where is order 1004?' })).text);

    const [, reply] = await transcript(events[0]!.data.conversationId as string);
    expect(reply!.metadata.toolFailures).toEqual(['get_order_details']);
    expect(events.at(-1)!.data).not.toHaveProperty('toolFailures'); // internal detail, not for the customer
  });

  it('reopens a resolved conversation when the customer writes again', async () => {
    const conversation = await createConversation(alice);
    await db.update(conversations).set({ status: 'resolved' }).where(eq(conversations.id, conversation.id));
    agentReplies([done()]);

    const events = parseSse((await say(alice, { conversationId: conversation.id, message: 'one more thing' })).text);

    expect(events.at(-1)!.data.conversationStatus).toBe('active');
  });
});

describe('approval requests', () => {
  async function askToCancel() {
    agentReplies(asksForApproval);
    const events = parseSse((await say(alice, { message: 'Please cancel order 1001' })).text);
    return { events, conversationId: events[0]!.data.conversationId as string };
  }

  it('pauses the conversation and shows the customer what they are approving', async () => {
    const { events, conversationId } = await askToCancel();

    expect(events.map((e) => e.event)).toEqual(['conversation', 'status', 'interrupt', 'done']);
    const [, request] = await transcript(conversationId);
    expect(events[2]!.data).toEqual({ messageId: request!.id, ...approvalRequest });
    expect(events[3]!.data).toMatchObject({ awaitingApproval: true, conversationStatus: 'awaiting_approval', message: approvalRequest.summary });
    expect(await statusOf(conversationId)).toBe('awaiting_approval');

    // After a page reload the request can be rebuilt from the stored message.
    const reloaded = await api().get(`/api/conversations/${conversationId}/messages`).set(as(alice));
    expect(reloaded.body.data.conversation.status).toBe('awaiting_approval');
    expect(reloaded.body.data.messages[1].metadata).toEqual({ sources: [], interrupt: approvalRequest });
  });

  it('does not accept a new message until the customer has answered', async () => {
    const { conversationId } = await askToCancel();
    streamAgent.mockClear();

    const response = await say(alice, { conversationId, message: 'hello?' });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('APPROVAL_PENDING');
    expect(streamAgent).not.toHaveBeenCalled();
    expect(await transcript(conversationId)).toHaveLength(2);
  });

  it('resumes the agent with the customer’s decision and records it', async () => {
    const { conversationId } = await askToCancel();
    agentReplies([
      { event: 'status', data: { message: 'Cancelling order #1001…' } },
      { event: 'token', data: { text: 'Order #1001 is cancelled.' } },
      done({ message: 'Order #1001 is cancelled.', intent: 'ORDER_CANCELLATION', tools_used: ['get_order_details', 'check_cancellation', 'cancel_order'] }),
    ]);

    const response = await decide(alice, conversationId, true);

    const events = parseSse(response.text);
    expect(events.map((e) => e.event)).toEqual(['conversation', 'status', 'token', 'done']);
    expect(events.at(-1)!.data).toMatchObject({ message: 'Order #1001 is cancelled.', awaitingApproval: false, conversationStatus: 'active' });

    const [path, body, token] = streamAgent.mock.calls[0]!;
    expect([path, body]).toEqual(['/agent/resume', { conversation_id: conversationId, approved: true }]);
    expect(verifyDelegationToken(token)).toEqual({ userId: alice.id, conversationId });

    const saved = await transcript(conversationId);
    expect(saved.map((m) => m.content)).toEqual(['Please cancel order 1001', approvalRequest.summary, 'Order #1001 is cancelled.']);
    expect(saved[1]!.metadata.interrupt).toMatchObject({ order_id: 1001, decision: 'approved' });
    expect(await statusOf(conversationId)).toBe('active');
  });

  it('passes on a refusal too', async () => {
    const { conversationId } = await askToCancel();
    agentReplies([done({ message: 'No problem, nothing was changed.' })]);

    await decide(alice, conversationId, false);

    expect(streamAgent.mock.calls[0]![1]).toEqual({ conversation_id: conversationId, approved: false });
    expect((await transcript(conversationId))[1]!.metadata.interrupt!.decision).toBe('declined');
  });

  it('acts on a double click only once', async () => {
    const { conversationId } = await askToCancel();
    agentReplies([done({ message: 'Order #1001 is cancelled.' })], [done({ message: 'Order #1001 is cancelled.' })]);

    const responses = await Promise.all([decide(alice, conversationId, true), decide(alice, conversationId, true)]);

    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(responses.find((r) => r.status === 409)!.body.error.code).toBe('NO_PENDING_APPROVAL');
    expect(streamAgent).toHaveBeenCalledOnce();
    expect(await transcript(conversationId)).toHaveLength(3);
  });

  it('can only be answered by the customer it was put to, and only when one is pending', async () => {
    const { conversationId } = await askToCancel();
    streamAgent.mockClear();

    expect((await decide(bob, conversationId, true)).status).toBe(404);
    expect((await api().post(`/api/chat/${conversationId}/resume`).send({ approved: true })).status).toBe(401);
    expect((await api().post(`/api/chat/${conversationId}/resume`).set(as(alice)).send({ approved: 'yes' })).status).toBe(400);
    expect(await statusOf(conversationId)).toBe('awaiting_approval');

    const idle = await createConversation(alice);
    const nothing = await decide(alice, idle.id, true);
    expect(nothing.status).toBe(409);
    expect(nothing.body.error.code).toBe('NO_PENDING_APPROVAL');
    expect(streamAgent).not.toHaveBeenCalled();
  });

  it('puts the request back if the AI service cannot be reached, so the customer can answer again', async () => {
    const { conversationId } = await askToCancel();
    agentReplies([new aiService.AiServiceError('AI service is unreachable')], [done({ message: 'Order #1001 is cancelled.' })]);

    const failed = parseSse((await decide(alice, conversationId, true)).text);
    expect(failed.at(-1)!.event).toBe('error');
    expect(await statusOf(conversationId)).toBe('awaiting_approval');
    expect((await transcript(conversationId))[1]!.metadata.interrupt).not.toHaveProperty('decision');

    const retried = parseSse((await decide(alice, conversationId, true)).text);
    expect(retried.at(-1)!.data.message).toBe('Order #1001 is cancelled.');
    expect(await statusOf(conversationId)).toBe('active');
  });

  it('does not put the request back when the AI service says there is nothing to approve', async () => {
    const { conversationId } = await askToCancel();
    agentReplies([new aiService.AiServiceError('There is nothing waiting for approval', 409, 'NO_PENDING_APPROVAL')]);

    const events = parseSse((await decide(alice, conversationId, true)).text);

    expect(events.at(-1)!.event).toBe('error');
    expect(await statusOf(conversationId)).toBe('active'); // the customer can simply ask again
  });
});

describe('escalated conversations', () => {
  it('stay escalated after the turn that escalated them, with the ticket number passed on', async () => {
    let conversationId = '';
    agentReplies([
      // During a real turn the agent calls the internal API, which flips the status.
      async () => {
        conversationId = (await db.select().from(conversations))[0]!.id;
        await db.update(conversations).set({ status: 'escalated' }).where(eq(conversations.id, conversationId));
      },
      done({ message: 'I have passed this to our support team (ticket #3018).', intent: 'HUMAN_ESCALATION', tools_used: ['escalate_to_human'], escalated: true, ticket_id: 3018 }),
    ]);

    const events = parseSse((await say(alice, { message: 'I was charged twice. Get me a person.' })).text);

    expect(events.at(-1)!.data).toMatchObject({ conversationStatus: 'escalated', ticketId: 3018 });
    expect(await statusOf(conversationId)).toBe('escalated');
    expect((await db.select().from(agentRuns))[0]).toMatchObject({ escalated: true, intent: 'HUMAN_ESCALATION' });
    expect((await transcript(conversationId))[1]!.metadata).toMatchObject({ escalated: true, ticketId: 3018 });
  });

  it('keep the AI out: later messages are stored for the support team and answered with a fixed note', async () => {
    const conversation = await createConversation(alice);
    await db.update(conversations).set({ status: 'escalated' }).where(eq(conversations.id, conversation.id));

    const events = parseSse((await say(alice, { conversationId: conversation.id, message: 'Here is my bank statement reference: 8841' })).text);

    expect(streamAgent).not.toHaveBeenCalled();
    expect(events.map((e) => e.event)).toEqual(['conversation', 'token', 'done']);
    expect(events.at(-1)!.data.message).toMatch(/with our support team/);
    expect(events.at(-1)!.data.conversationStatus).toBe('escalated');

    const saved = await transcript(conversation.id);
    expect(saved.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(saved[0]!.content).toBe('Here is my bank statement reference: 8841');
    expect(saved[1]!.metadata).toEqual({ paused: true });
    expect(await db.$count(agentRuns)).toBe(0);
  });
});
