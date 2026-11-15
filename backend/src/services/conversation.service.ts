import { asc, desc, eq, sql } from 'drizzle-orm';
import { db, type DbOrTx } from '../db/index.js';
import { conversations, messages, type Conversation, type Message, type MessageMetadata } from '../db/schema.js';
import { isAdmin, type Actor } from '../types/actor.js';
import { NotFoundError } from '../utils/errors.js';
import { offsetOf, type Page } from '../utils/http.js';
import type { EscalateInput } from '../validators/conversations.js';
import { recordAudit } from './audit.service.js';

export type ConversationListItem = Conversation & { lastMessage: string | null };

/** A conversation the actor may access. Missing and not-yours both produce the same 404. */
export async function findOwnedConversation(
  executor: DbOrTx,
  actor: Actor,
  conversationId: string,
  options: { lock?: boolean } = {},
): Promise<Conversation> {
  const query = executor.select().from(conversations).where(eq(conversations.id, conversationId));
  const [conversation] = options.lock ? await query.for('update') : await query;

  const scopedElsewhere = actor.conversationId !== undefined && actor.conversationId !== conversationId;
  if (!conversation || scopedElsewhere || (conversation.userId !== actor.userId && !isAdmin(actor))) {
    throw new NotFoundError('Conversation');
  }
  return conversation;
}

/** The actor's own conversations, most recently active first. */
export async function listConversations(
  actor: Actor,
  query: { page: number; limit: number },
): Promise<Page<ConversationListItem>> {
  const where = eq(conversations.userId, actor.userId);

  const [items, total] = await Promise.all([
    db
      .select({
        id: conversations.id,
        userId: conversations.userId,
        title: conversations.title,
        status: conversations.status,
        createdAt: conversations.createdAt,
        updatedAt: conversations.updatedAt,
        lastMessage: sql<string | null>`(
          select left(m.content, 140) from messages m
          where m.conversation_id = "conversations"."id"
          order by m.created_at desc limit 1
        )`,
      })
      .from(conversations)
      .where(where)
      .orderBy(desc(conversations.updatedAt))
      .limit(query.limit)
      .offset(offsetOf(query)),
    db.$count(conversations, where),
  ]);
  return { items, total };
}

/** Customers get only what the chat UI needs; token counts, latency and the like are for admins. */
function customerSafeMetadata(metadata: MessageMetadata): MessageMetadata {
  return {
    ...(metadata.sources ? { sources: metadata.sources } : {}),
    ...(metadata.interrupt ? { interrupt: metadata.interrupt } : {}),
    ...(metadata.ticketId ? { ticketId: metadata.ticketId } : {}),
    ...(metadata.paused ? { paused: true } : {}),
  };
}

export async function getMessages(
  actor: Actor,
  conversationId: string,
): Promise<{ conversation: Conversation; messages: Message[] }> {
  const conversation = await findOwnedConversation(db, actor, conversationId);
  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversation.id))
    .orderBy(asc(messages.createdAt));

  return {
    conversation,
    messages: isAdmin(actor) ? rows : rows.map((row) => ({ ...row, metadata: customerSafeMetadata(row.metadata) })),
  };
}

/** Hands a conversation to human support. While escalated, the AI stops replying in it. */
export async function escalateConversation(
  actor: Actor,
  conversationId: string,
  input: EscalateInput,
): Promise<Conversation> {
  return db.transaction(async (tx) => {
    const conversation = await findOwnedConversation(tx, actor, conversationId, { lock: true });
    if (conversation.status === 'escalated') return conversation;

    const [updated] = await tx
      .update(conversations)
      .set({ status: 'escalated' })
      .where(eq(conversations.id, conversation.id))
      .returning();
    if (!updated) throw new NotFoundError('Conversation');

    await recordAudit(tx, actor, {
      action: 'conversation.escalate',
      entity: 'conversation',
      entityId: conversation.id,
      payload: { reason: input.reason, previousStatus: conversation.status },
    });
    return updated;
  });
}
