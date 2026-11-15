import { and, asc, count, desc, eq, gte, ilike, or, sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import {
  agentRuns,
  conversations,
  messages,
  orders,
  refundRequests,
  supportTickets,
  users,
} from '../db/schema.js';
import { NotFoundError } from '../utils/errors.js';
import { escapeLike, offsetOf } from '../utils/http.js';
import type { AdminConversationsQuery, AdminCustomersQuery, MetricsQuery } from '../validators/admin.js';
import { toPublicUser } from './auth.service.js';

/**
 * Read models for the admin dashboard. Every function here assumes the route
 * already required the admin role; there are no per-user ownership checks.
 */

const customerColumns = { id: users.id, name: users.name, email: users.email };

// ---- Conversations -------------------------------------------------------------

export async function listConversations(query: AdminConversationsQuery) {
  const where = and(
    query.status ? eq(conversations.status, query.status) : undefined,
    query.userId ? eq(conversations.userId, query.userId) : undefined,
  );

  const [rows, total] = await Promise.all([
    db
      .select({
        conversation: conversations,
        customer: customerColumns,
        messageCount: sql<number>`(
          select count(*)::int from messages m where m.conversation_id = "conversations"."id"
        )`,
      })
      .from(conversations)
      .innerJoin(users, eq(users.id, conversations.userId))
      .where(where)
      .orderBy(desc(conversations.updatedAt))
      .limit(query.limit)
      .offset(offsetOf(query)),
    db.$count(conversations, where),
  ]);

  return {
    items: rows.map(({ conversation, customer, messageCount }) => ({ ...conversation, customer, messageCount })),
    total,
  };
}

/** Full transcript including per-message agent metadata (intent, tools, sources, tokens, latency). */
export async function getConversation(conversationId: string) {
  const [row] = await db
    .select({ conversation: conversations, customer: customerColumns })
    .from(conversations)
    .innerJoin(users, eq(users.id, conversations.userId))
    .where(eq(conversations.id, conversationId));
  if (!row) throw new NotFoundError('Conversation');

  const [transcript, tickets] = await Promise.all([
    db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(asc(messages.createdAt)),
    db
      .select()
      .from(supportTickets)
      .where(eq(supportTickets.conversationId, conversationId))
      .orderBy(desc(supportTickets.createdAt)),
  ]);

  return { ...row.conversation, customer: row.customer, messages: transcript, tickets };
}

// ---- Customers -----------------------------------------------------------------

export async function listCustomers(query: AdminCustomersQuery) {
  const pattern = query.search ? `%${escapeLike(query.search)}%` : undefined;
  const where = and(
    eq(users.role, 'customer'),
    pattern ? or(ilike(users.name, pattern), ilike(users.email, pattern)) : undefined,
  );

  const [items, total] = await Promise.all([
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        createdAt: users.createdAt,
        orderCount: sql<number>`(select count(*)::int from orders o where o.user_id = "users"."id")`,
        totalSpent: sql<number>`(
          select coalesce(sum(o.total_amount), 0)::float8 from orders o
          where o.user_id = "users"."id" and o.status <> 'cancelled'
        )`,
        openTickets: sql<number>`(
          select count(*)::int from support_tickets t
          where t.user_id = "users"."id" and t.status in ('open', 'in_progress')
        )`,
      })
      .from(users)
      .where(where)
      .orderBy(asc(users.name), asc(users.id))
      .limit(query.limit)
      .offset(offsetOf(query)),
    db.$count(users, where),
  ]);
  return { items, total };
}

const RECENT = 10;

export async function getCustomer(userId: number) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw new NotFoundError('Customer');

  const [recentOrders, tickets, refunds, recentConversations] = await Promise.all([
    db.select().from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.createdAt)).limit(RECENT),
    db.select().from(supportTickets).where(eq(supportTickets.userId, userId)).orderBy(desc(supportTickets.createdAt)).limit(RECENT),
    db.select().from(refundRequests).where(eq(refundRequests.userId, userId)).orderBy(desc(refundRequests.createdAt)).limit(RECENT),
    db.select().from(conversations).where(eq(conversations.userId, userId)).orderBy(desc(conversations.updatedAt)).limit(RECENT),
  ]);

  return { ...toPublicUser(user), orders: recentOrders, tickets, refunds, conversations: recentConversations };
}

// ---- Metrics -------------------------------------------------------------------

const ratio = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 1000) / 1000);
const tally = <K extends string>(rows: { key: K; total: number }[]) =>
  Object.fromEntries(rows.map((row) => [row.key, row.total])) as Partial<Record<K, number>>;

/** Support and agent performance over the last `days` days. */
export async function getMetrics(query: MetricsQuery) {
  const since = new Date(Date.now() - query.days * 24 * 60 * 60 * 1000);
  const day = sql<string>`to_char(date_trunc('day', ${agentRuns.createdAt}), 'YYYY-MM-DD')`;

  const [ticketTotals, ticketsByStatus, ticketsByPriority, conversationsByStatus, agentTotals, intents, daily] =
    await Promise.all([
      db
        .select({
          total: count(),
          unresolved: sql<number>`count(*) filter (where ${supportTickets.status} in ('open', 'in_progress'))::int`,
          avgResolutionHours: sql<number | null>`
            (avg(extract(epoch from (${supportTickets.resolvedAt} - ${supportTickets.createdAt})) / 3600)
              filter (where ${supportTickets.resolvedAt} is not null))::float8`,
        })
        .from(supportTickets)
        .where(gte(supportTickets.createdAt, since)),
      db
        .select({ key: supportTickets.status, total: count() })
        .from(supportTickets)
        .where(gte(supportTickets.createdAt, since))
        .groupBy(supportTickets.status),
      db
        .select({ key: supportTickets.priority, total: count() })
        .from(supportTickets)
        .where(gte(supportTickets.createdAt, since))
        .groupBy(supportTickets.priority),
      db
        .select({ key: conversations.status, total: count() })
        .from(conversations)
        .where(gte(conversations.createdAt, since))
        .groupBy(conversations.status),
      db
        .select({
          runs: count(),
          avgLatencyMs: sql<number | null>`avg(${agentRuns.latencyMs})::float8`,
          p95LatencyMs: sql<number | null>`
            (percentile_cont(0.95) within group (order by ${agentRuns.latencyMs}))::float8`,
          promptTokens: sql<number>`coalesce(sum(${agentRuns.promptTokens}), 0)::int`,
          completionTokens: sql<number>`coalesce(sum(${agentRuns.completionTokens}), 0)::int`,
          errors: sql<number>`count(*) filter (where ${agentRuns.error} is not null)::int`,
          escalated: sql<number>`count(*) filter (where ${agentRuns.escalated})::int`,
        })
        .from(agentRuns)
        .where(gte(agentRuns.createdAt, since)),
      db
        .select({ intent: sql<string>`coalesce(${agentRuns.intent}, 'UNKNOWN')`, total: count() })
        .from(agentRuns)
        .where(gte(agentRuns.createdAt, since))
        .groupBy(sql`1`)
        .orderBy(desc(count())),
      db
        .select({
          day,
          runs: count(),
          tokens: sql<number>`coalesce(sum(${agentRuns.promptTokens} + ${agentRuns.completionTokens}), 0)::int`,
          avgLatencyMs: sql<number>`coalesce(avg(${agentRuns.latencyMs}), 0)::float8`,
        })
        .from(agentRuns)
        .where(gte(agentRuns.createdAt, since))
        .groupBy(sql`1`)
        .orderBy(sql`1`),
    ]);

  const tickets = ticketTotals[0] ?? { total: 0, unresolved: 0, avgResolutionHours: null };
  const agent = agentTotals[0] ?? {
    runs: 0,
    avgLatencyMs: null,
    p95LatencyMs: null,
    promptTokens: 0,
    completionTokens: 0,
    errors: 0,
    escalated: 0,
  };
  const conversationStatus = tally(conversationsByStatus);
  const conversationTotal = conversationsByStatus.reduce((sum, row) => sum + row.total, 0);
  const resolvedTickets = tickets.total - tickets.unresolved;
  const round = (value: number | null) => (value === null ? null : Math.round(value * 10) / 10);

  return {
    rangeDays: query.days,
    since: since.toISOString(),
    tickets: {
      total: tickets.total,
      unresolved: tickets.unresolved,
      resolved: resolvedTickets,
      resolutionRate: ratio(resolvedTickets, tickets.total),
      avgResolutionHours: round(tickets.avgResolutionHours),
      byStatus: tally(ticketsByStatus),
      byPriority: tally(ticketsByPriority),
    },
    conversations: {
      total: conversationTotal,
      escalated: conversationStatus.escalated ?? 0,
      escalationRate: ratio(conversationStatus.escalated ?? 0, conversationTotal),
      byStatus: conversationStatus,
    },
    agent: {
      runs: agent.runs,
      avgLatencyMs: round(agent.avgLatencyMs),
      p95LatencyMs: round(agent.p95LatencyMs),
      promptTokens: agent.promptTokens,
      completionTokens: agent.completionTokens,
      totalTokens: agent.promptTokens + agent.completionTokens,
      errorRate: ratio(agent.errors, agent.runs),
      escalationRate: ratio(agent.escalated, agent.runs),
      intents: intents.map((row) => ({ intent: row.intent, count: row.total })),
      daily: daily.map((row) => ({ ...row, avgLatencyMs: Math.round(row.avgLatencyMs) })),
    },
  };
}
