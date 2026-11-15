import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { conversations, supportTickets, users, type SupportTicket } from '../db/schema.js';
import { isAdmin, type Actor } from '../types/actor.js';
import { NotFoundError } from '../utils/errors.js';
import { offsetOf, type Page } from '../utils/http.js';
import type { CreateTicketInput, ListTicketsQuery, UpdateTicketInput } from '../validators/tickets.js';
import { recordAudit } from './audit.service.js';

export type TicketView = SupportTicket & { customer: { id: number; name: string; email: string } };

const UNRESOLVED: SupportTicket['status'][] = ['open', 'in_progress'];
const isResolved = (status: SupportTicket['status']) => !UNRESOLVED.includes(status);

const ticketWithCustomer = {
  ticket: supportTickets,
  customer: { id: users.id, name: users.name, email: users.email },
};

/** Created by a customer directly (source: manual) or by the AI agent for them (source: agent). */
export async function createTicket(actor: Actor, input: CreateTicketInput): Promise<SupportTicket> {
  return db.transaction(async (tx) => {
    const conversationId = input.conversationId ?? actor.conversationId ?? null;
    if (conversationId) {
      const [conversation] = await tx.select().from(conversations).where(eq(conversations.id, conversationId));
      if (!conversation || conversation.userId !== actor.userId) throw new NotFoundError('Conversation');
    }

    const [ticket] = await tx
      .insert(supportTickets)
      .values({
        userId: actor.userId,
        conversationId,
        issue: input.issue,
        priority: input.priority ?? 'medium',
        source: actor.via === 'agent' ? 'agent' : 'manual',
      })
      .returning();
    if (!ticket) throw new Error('ticket insert returned no row');

    await recordAudit(tx, actor, {
      action: 'ticket.create',
      entity: 'ticket',
      entityId: ticket.id,
      payload: { priority: ticket.priority, source: ticket.source },
    });
    return ticket;
  });
}

/** Customers see their own tickets; admins see everyone's. */
export async function listTickets(actor: Actor, query: ListTicketsQuery): Promise<Page<TicketView>> {
  const where = and(
    isAdmin(actor) ? undefined : eq(supportTickets.userId, actor.userId),
    query.status ? eq(supportTickets.status, query.status) : undefined,
    query.priority ? eq(supportTickets.priority, query.priority) : undefined,
    query.unresolved ? inArray(supportTickets.status, UNRESOLVED) : undefined,
  );

  const [rows, total] = await Promise.all([
    db
      .select(ticketWithCustomer)
      .from(supportTickets)
      .innerJoin(users, eq(users.id, supportTickets.userId))
      .where(where)
      .orderBy(desc(supportTickets.createdAt), desc(supportTickets.id))
      .limit(query.limit)
      .offset(offsetOf(query)),
    db.$count(supportTickets, where),
  ]);
  return { items: rows.map(({ ticket, customer }) => ({ ...ticket, customer })), total };
}

export async function getTicket(actor: Actor, ticketId: number): Promise<TicketView> {
  const [row] = await db
    .select(ticketWithCustomer)
    .from(supportTickets)
    .innerJoin(users, eq(users.id, supportTickets.userId))
    .where(eq(supportTickets.id, ticketId));

  if (!row || (row.ticket.userId !== actor.userId && !isAdmin(actor))) throw new NotFoundError('Ticket');
  return { ...row.ticket, customer: row.customer };
}

/** Admin only (enforced by the route). Resolving a ticket hands its escalated conversation back to the AI. */
export async function updateTicket(actor: Actor, ticketId: number, input: UpdateTicketInput): Promise<SupportTicket> {
  return db.transaction(async (tx) => {
    const [ticket] = await tx.select().from(supportTickets).where(eq(supportTickets.id, ticketId)).for('update');
    if (!ticket) throw new NotFoundError('Ticket');

    const status = input.status ?? ticket.status;
    const priority = input.priority ?? ticket.priority;
    const becameResolved = isResolved(status) && !isResolved(ticket.status);
    const resolvedAt = isResolved(status) ? (becameResolved ? new Date() : ticket.resolvedAt) : null;

    const [updated] = await tx
      .update(supportTickets)
      .set({ status, priority, resolvedAt })
      .where(eq(supportTickets.id, ticket.id))
      .returning();
    if (!updated) throw new NotFoundError('Ticket');

    if (becameResolved && ticket.conversationId) {
      await tx
        .update(conversations)
        .set({ status: 'active' })
        .where(and(eq(conversations.id, ticket.conversationId), eq(conversations.status, 'escalated')));
    }

    await recordAudit(tx, actor, {
      action: 'ticket.update',
      entity: 'ticket',
      entityId: ticket.id,
      payload: {
        from: { status: ticket.status, priority: ticket.priority },
        to: { status, priority },
      },
    });
    return updated;
  });
}
