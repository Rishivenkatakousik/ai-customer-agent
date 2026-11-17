import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { agentRuns, conversations, messages, type Conversation, type Message, type MessageMetadata } from '../db/schema.js';
import type { Actor } from '../types/actor.js';
import { ConflictError } from '../utils/errors.js';
import { signDelegationToken } from '../utils/jwt.js';
import { logger } from '../utils/logger.js';
import type { ApprovalInput, ChatInput } from '../validators/chat.js';
import * as aiService from './ai.service.js';
import { findOwnedConversation } from './conversation.service.js';

/**
 * What the browser receives, in order:
 *
 *   conversation  { conversationId, title, status, userMessageId? }   always first
 *   status        { message }                                         what the agent is doing
 *   token         { text, replace? }                                  the reply as it is written
 *   interrupt     { messageId, type, summary, ... }                   the agent needs approval
 *   done          { messageId, message, sources, awaitingApproval, conversationStatus, ticketId }
 *   error         { code, message }                                   instead of done
 *
 * Only customer-safe fields are sent. Intent, tools, token counts and latency are
 * stored with the message for the admin views.
 */
export type ChatEvent = { event: string; data: Record<string, unknown> };
export type Turn = { conversation: Conversation; events: AsyncGenerator<ChatEvent> };

const UNAVAILABLE = {
  code: 'AGENT_UNAVAILABLE',
  message: 'Our assistant is unavailable right now. Please try again in a moment.',
};
const PAUSED_REPLY =
  'This conversation is now with our support team. I have added your message for them, and a representative will reply as soon as possible.';

const titleFrom = (message: string) => {
  const line = message.replace(/\s+/g, ' ').trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};

/** The shape of the AI service's `done` event (snake_case, as Python sends it). */
type AgentResult = {
  message: string;
  awaiting_approval: boolean;
  interrupt: Record<string, unknown> | null;
  intent: string | null;
  confidence: number | null;
  tools_used: string[];
  tool_failures?: string[];
  sources: NonNullable<MessageMetadata['sources']>;
  escalated: boolean;
  ticket_id: number | null;
  usage: { prompt_tokens: number; completion_tokens: number };
  latency_ms: number;
  error: string | null;
};

function isAgentResult(data: Record<string, unknown>): data is AgentResult {
  return typeof data.message === 'string' && typeof data.awaiting_approval === 'boolean';
}

// ---- Starting a turn ------------------------------------------------------------------------

/**
 * Records the customer's message and returns the stream of what happens next.
 *
 * Everything that can be refused (unknown conversation, an approval still pending) is
 * refused here, before any streaming starts, so the route can answer with a normal
 * JSON error. Once this returns, the turn is under way.
 */
export async function startTurn(actor: Actor, input: ChatInput): Promise<Turn> {
  const { conversation, userMessage } = await db.transaction(async (tx) => {
    let current: Conversation;
    if (input.conversationId) {
      current = await findOwnedConversation(tx, actor, input.conversationId, { lock: true });
      if (current.status === 'awaiting_approval') {
        throw new ConflictError('APPROVAL_PENDING', 'Please approve or decline the pending request before sending another message.');
      }
    } else {
      const [created] = await tx.insert(conversations).values({ userId: actor.userId, title: titleFrom(input.message) }).returning();
      if (!created) throw new Error('conversation insert returned no row');
      current = created;
    }

    const [saved] = await tx.insert(messages).values({ conversationId: current.id, role: 'user', content: input.message }).returning();
    if (!saved) throw new Error('message insert returned no row');

    // Touches updated_at; a conversation marked resolved becomes active again when the customer writes.
    const [touched] = await tx
      .update(conversations)
      .set({ status: current.status === 'resolved' ? 'active' : current.status })
      .where(eq(conversations.id, current.id))
      .returning();
    return { conversation: touched ?? current, userMessage: saved };
  });

  const opening: ChatEvent = {
    event: 'conversation',
    data: { conversationId: conversation.id, title: conversation.title, status: conversation.status, userMessageId: userMessage.id },
  };

  // While a person is handling the conversation the AI stays out of it.
  const events =
    conversation.status === 'escalated'
      ? pausedReply(conversation, opening)
      : runAgent(conversation, opening, '/agent/chat', { conversation_id: conversation.id, message: input.message });
  return { conversation, events };
}

/** Continues a turn that is waiting for the customer to approve or decline an action. */
export async function startApproval(actor: Actor, conversationId: string, input: ApprovalInput): Promise<Turn> {
  const { conversation, request } = await db.transaction(async (tx) => {
    const current = await findOwnedConversation(tx, actor, conversationId, { lock: true });
    if (current.status !== 'awaiting_approval') {
      throw new ConflictError('NO_PENDING_APPROVAL', 'There is nothing waiting for your approval in this conversation.');
    }

    // Taking the conversation out of "awaiting" inside the row lock is what makes a
    // double click harmless: the second request no longer finds anything to approve.
    const [claimed] = await tx.update(conversations).set({ status: 'active' }).where(eq(conversations.id, current.id)).returning();

    const [pending] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, current.id), sql`${messages.metadata} ? 'interrupt'`))
      .orderBy(desc(messages.createdAt))
      .limit(1);
    if (pending) await setDecision(tx, pending, input.approved ? 'approved' : 'declined');

    return { conversation: claimed ?? current, request: pending };
  });

  const opening: ChatEvent = {
    event: 'conversation',
    data: { conversationId: conversation.id, title: conversation.title, status: conversation.status },
  };
  const events = runAgent(
    conversation,
    opening,
    '/agent/resume',
    { conversation_id: conversation.id, approved: input.approved },
    // If the AI service cannot be reached, put the request back so the customer can answer again.
    async () => {
      await db.transaction(async (tx) => {
        await tx.update(conversations).set({ status: 'awaiting_approval' }).where(eq(conversations.id, conversation.id));
        if (request) await setDecision(tx, request, undefined);
      });
    },
  );
  return { conversation, events };
}

type Executor = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function setDecision(tx: Executor, message: Message, decision: 'approved' | 'declined' | undefined) {
  const { decision: _previous, ...request } = message.metadata.interrupt ?? {};
  const interrupt = decision ? { ...request, decision } : request;
  await tx
    .update(messages)
    .set({ metadata: { ...message.metadata, interrupt } })
    .where(eq(messages.id, message.id));
}

// ---- Running it -----------------------------------------------------------------------------

async function* runAgent(
  conversation: Conversation,
  opening: ChatEvent,
  path: '/agent/chat' | '/agent/resume',
  body: Record<string, unknown>,
  undo?: () => Promise<void>,
): AsyncGenerator<ChatEvent> {
  yield opening;

  const started = Date.now();
  // Issued per turn and valid for minutes: it lets the AI service act for this customer,
  // in this conversation, and nothing else.
  const userToken = signDelegationToken({ userId: conversation.userId, conversationId: conversation.id });

  try {
    let finished = false;
    for await (const { event, data } of aiService.streamAgent(path, body, userToken)) {
      if (event === 'status' || event === 'token') {
        yield { event, data };
      } else if (event === 'error') {
        throw new aiService.AiServiceError(String(data.message ?? 'The agent reported an error'), undefined, String(data.code ?? ''));
      } else if (event === 'done' && isAgentResult(data)) {
        const { reply, status } = await saveReply(conversation, data);
        finished = true;
        // (The AI service's own `interrupt` event is skipped above: ours carries the saved message id.)
        if (data.awaiting_approval && data.interrupt) {
          yield { event: 'interrupt', data: { messageId: reply.id, ...data.interrupt } };
        }
        yield {
          event: 'done',
          data: {
            messageId: reply.id,
            message: reply.content,
            sources: data.sources,
            awaitingApproval: data.awaiting_approval,
            conversationStatus: status,
            ticketId: data.ticket_id,
          },
        };
      }
    }
    if (!finished) throw new aiService.AiServiceError('The agent stream ended before the reply was complete');
  } catch (err) {
    logger.error({ err, conversationId: conversation.id, path }, 'agent turn failed');
    // A refusal such as "nothing to approve" means the two services disagree about the
    // conversation; putting the request back would only repeat the failure.
    const refused = err instanceof aiService.AiServiceError && err.status === 409;
    await Promise.allSettled([
      db.insert(agentRuns).values({
        conversationId: conversation.id,
        latencyMs: Date.now() - started,
        error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
      }),
      undo && !refused ? undo() : Promise.resolve(),
    ]);
    yield { event: 'error', data: UNAVAILABLE };
  }
}

/** Stores the assistant's reply, the metrics for the turn and the conversation's new status together. */
async function saveReply(conversation: Conversation, result: AgentResult): Promise<{ reply: Message; status: Conversation['status'] }> {
  const metadata: MessageMetadata = {
    intent: result.intent,
    confidence: result.confidence,
    toolsUsed: result.tools_used,
    sources: result.sources,
    usage: { promptTokens: result.usage.prompt_tokens, completionTokens: result.usage.completion_tokens },
    latencyMs: result.latency_ms,
    ...(result.awaiting_approval && result.interrupt ? { interrupt: result.interrupt } : {}),
    ...(result.ticket_id ? { ticketId: result.ticket_id } : {}),
    ...(result.escalated ? { escalated: true } : {}),
    ...(result.error ? { error: result.error } : {}),
    ...(result.tool_failures?.length ? { toolFailures: result.tool_failures } : {}),
  };

  return db.transaction(async (tx) => {
    const [reply] = await tx
      .insert(messages)
      .values({ conversationId: conversation.id, role: 'assistant', content: result.message, metadata })
      .returning();
    if (!reply) throw new Error('message insert returned no row');

    await tx.insert(agentRuns).values({
      conversationId: conversation.id,
      messageId: reply.id,
      intent: result.intent,
      toolsUsed: result.tools_used,
      promptTokens: result.usage.prompt_tokens,
      completionTokens: result.usage.completion_tokens,
      latencyMs: result.latency_ms,
      escalated: result.escalated,
      error: result.error,
    });

    // "escalated" is set by the agent's own call to the internal API during the turn and
    // must survive; otherwise the status follows whether an approval is now pending.
    const next = result.awaiting_approval ? 'awaiting_approval' : 'active';
    const [updated] = await tx
      .update(conversations)
      .set({ status: sql`CASE WHEN ${conversations.status} = 'escalated' THEN ${conversations.status} ELSE ${next}::conversation_status END` })
      .where(eq(conversations.id, conversation.id))
      .returning({ status: conversations.status });

    return { reply, status: updated?.status ?? next };
  });
}

async function* pausedReply(conversation: Conversation, opening: ChatEvent): AsyncGenerator<ChatEvent> {
  yield opening;
  const [reply] = await db
    .insert(messages)
    .values({ conversationId: conversation.id, role: 'assistant', content: PAUSED_REPLY, metadata: { paused: true } })
    .returning();
  yield { event: 'token', data: { text: PAUSED_REPLY } };
  yield {
    event: 'done',
    data: {
      messageId: reply?.id ?? null,
      message: PAUSED_REPLY,
      sources: [],
      awaitingApproval: false,
      conversationStatus: conversation.status,
      ticketId: null,
    },
  };
}
