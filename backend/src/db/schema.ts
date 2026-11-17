import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

/**
 * Must match OPENAI_EMBEDDING_MODEL / EMBEDDING_DIM used by the AI service.
 * Changing it needs a migration and a full re-embed of the knowledge base.
 */
export const EMBEDDING_DIM = 1536;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const money = (name: string) => numeric(name, { precision: 10, scale: 2, mode: 'number' });

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const userRole = pgEnum('user_role', ['customer', 'admin']);
export const orderStatus = pgEnum('order_status', [
  'pending',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
]);
export const shipmentStatus = pgEnum('shipment_status', [
  'label_created',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'exception',
  'cancelled',
]);
export const refundStatus = pgEnum('refund_status', ['pending', 'approved', 'rejected', 'processed']);
export const conversationStatus = pgEnum('conversation_status', [
  'active',
  'awaiting_approval',
  'escalated',
  'resolved',
]);
export const messageRole = pgEnum('message_role', ['user', 'assistant', 'system']);
export const ticketPriority = pgEnum('ticket_priority', ['low', 'medium', 'high', 'urgent']);
export const ticketStatus = pgEnum('ticket_status', ['open', 'in_progress', 'resolved', 'closed']);
export const ticketSource = pgEnum('ticket_source', ['agent', 'manual']);
export const documentStatus = pgEnum('document_processing_status', [
  'pending',
  'processing',
  'ready',
  'failed',
]);
export const actorType = pgEnum('actor_type', ['user', 'agent', 'admin', 'system']);

// ---------------------------------------------------------------------------
// Customers, catalogue, orders
// ---------------------------------------------------------------------------

export const users = pgTable('users', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  name: text('name').notNull(),
  /** Always stored lower-cased. */
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: userRole('role').notNull().default('customer'),
  createdAt: createdAt(),
});

export const products = pgTable(
  'products',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').notNull().default('general'),
    price: money('price').notNull(),
    stock: integer('stock').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [check('products_stock_non_negative', sql`${t.stock} >= 0`)],
);

export const orders = pgTable(
  'orders',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity({ startWith: 1001 }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: orderStatus('status').notNull().default('pending'),
    totalAmount: money('total_amount').notNull(),
    shippingAddress: text('shipping_address').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('orders_user_created_idx').on(t.userId, t.createdAt)],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: integer('product_id')
      .notNull()
      .references(() => products.id),
    quantity: integer('quantity').notNull(),
    /** Price at the time of purchase; products.price may change later. */
    unitPrice: money('unit_price').notNull(),
  },
  (t) => [
    index('order_items_order_idx').on(t.orderId),
    check('order_items_quantity_positive', sql`${t.quantity} > 0`),
  ],
);

export type ShipmentEvent = {
  status: string;
  description: string;
  location: string | null;
  timestamp: string;
};

export const shipments = pgTable('shipments', {
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
  orderId: integer('order_id')
    .notNull()
    .unique()
    .references(() => orders.id, { onDelete: 'cascade' }),
  carrier: text('carrier').notNull(),
  trackingNumber: text('tracking_number').notNull(),
  status: shipmentStatus('status').notNull().default('label_created'),
  events: jsonb('events').$type<ShipmentEvent[]>().notNull().default([]),
  estimatedDelivery: timestamp('estimated_delivery', { withTimezone: true }),
  shippedAt: timestamp('shipped_at', { withTimezone: true }),
  deliveredAt: timestamp('delivered_at', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const refundRequests = pgTable(
  'refund_requests',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity({ startWith: 5001 }),
    orderId: integer('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    amount: money('amount').notNull(),
    reason: text('reason').notNull(),
    status: refundStatus('status').notNull().default('pending'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('refund_requests_order_idx').on(t.orderId), index('refund_requests_user_idx').on(t.userId)],
);

// ---------------------------------------------------------------------------
// Conversations and support
// ---------------------------------------------------------------------------

export const conversations = pgTable(
  'conversations',
  {
    /** Also used as the LangGraph thread_id. */
    id: uuid('id').primaryKey().defaultRandom(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull().default('New conversation'),
    status: conversationStatus('status').notNull().default('active'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('conversations_user_updated_idx').on(t.userId, t.updatedAt),
    index('conversations_status_idx').on(t.status),
  ],
);

/** What the AI service reports about how an assistant message was produced. */
export type MessageMetadata = {
  intent?: string | null;
  confidence?: number | null;
  toolsUsed?: string[];
  /** Tools that malfunctioned (backend down, bad arguments), as opposed to reporting bad news. */
  toolFailures?: string[];
  /** Knowledge-base passages the reply cites; `index` is the number used in the text, e.g. [1]. */
  sources?: { index?: number; documentId: string; filename: string; page?: number | null; chunkIndex?: number | null }[];
  usage?: { promptTokens: number; completionTokens: number };
  latencyMs?: number;
  /**
   * Present on a message that asks the customer to approve an action.
   * `decision` is added once they answer.
   */
  interrupt?: Record<string, unknown> & { decision?: 'approved' | 'declined' };
  ticketId?: number | null;
  escalated?: boolean;
  error?: string | null;
  /** The AI was not consulted: the conversation is with human support. */
  paused?: boolean;
  [key: string]: unknown;
};

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: messageRole('role').notNull(),
    content: text('content').notNull(),
    metadata: jsonb('metadata').$type<MessageMetadata>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('messages_conversation_created_idx').on(t.conversationId, t.createdAt)],
);

export const supportTickets = pgTable(
  'support_tickets',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity({ startWith: 3001 }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
    issue: text('issue').notNull(),
    priority: ticketPriority('priority').notNull().default('medium'),
    status: ticketStatus('status').notNull().default('open'),
    source: ticketSource('source').notNull().default('manual'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('support_tickets_user_idx').on(t.userId),
    index('support_tickets_status_idx').on(t.status),
    index('support_tickets_conversation_idx').on(t.conversationId),
  ],
);

// ---------------------------------------------------------------------------
// Knowledge base (RAG)
// ---------------------------------------------------------------------------

export const knowledgeDocuments = pgTable('knowledge_documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  filename: text('filename').notNull(),
  /** pdf | docx | txt */
  documentType: text('document_type').notNull(),
  mimeType: text('mime_type').notNull(),
  /** File name inside UPLOAD_DIR (never a client-supplied path). */
  storagePath: text('storage_path').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  processingStatus: documentStatus('processing_status').notNull().default('pending'),
  chunkCount: integer('chunk_count').notNull().default(0),
  error: text('error'),
  uploadedBy: integer('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Postgres full-text search document (used for the keyword half of hybrid search). */
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/**
 * Written and searched by the AI service (its restricted DB role has access to
 * this table only). The schema is still owned here so migrations stay in one place.
 */
export const knowledgeChunks = pgTable(
  'knowledge_chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => knowledgeDocuments.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIM }).notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    /** Kept up to date by Postgres from `content`; nobody writes it. */
    contentSearch: tsvector('content_search')
      .notNull()
      .generatedAlwaysAs(sql`to_tsvector('english', content)`),
    createdAt: createdAt(),
  },
  (t) => [
    index('knowledge_chunks_document_idx').on(t.documentId),
    index('knowledge_chunks_embedding_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('knowledge_chunks_content_search_idx').using('gin', t.contentSearch),
  ],
);

// ---------------------------------------------------------------------------
// Reliability and observability
// ---------------------------------------------------------------------------

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorType: actorType('actor_type').notNull(),
    /** The user who acted, or on whose behalf the agent acted. */
    actorId: integer('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    requestId: text('request_id'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_logs_entity_idx').on(t.entity, t.entityId),
    index('audit_logs_created_idx').on(t.createdAt),
  ],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** "<METHOD> <path>", so one key cannot be replayed against another resource. */
    route: text('route').notNull(),
    /** Null while the first request is still running. */
    responseStatus: integer('response_status'),
    responseBody: jsonb('response_body'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('idempotency_keys_scope_idx').on(t.key, t.userId, t.route)],
);

/** One row per agent turn; feeds the admin metrics dashboard. */
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    messageId: uuid('message_id').references(() => messages.id, { onDelete: 'set null' }),
    intent: text('intent'),
    toolsUsed: jsonb('tools_used').$type<string[]>().notNull().default([]),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    latencyMs: integer('latency_ms').notNull().default(0),
    escalated: boolean('escalated').notNull().default(false),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [
    index('agent_runs_conversation_idx').on(t.conversationId),
    index('agent_runs_created_idx').on(t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export type User = typeof users.$inferSelect;
export type Product = typeof products.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type OrderItem = typeof orderItems.$inferSelect;
export type Shipment = typeof shipments.$inferSelect;
export type RefundRequest = typeof refundRequests.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type SupportTicket = typeof supportTickets.$inferSelect;
export type KnowledgeDocument = typeof knowledgeDocuments.$inferSelect;
export type AuditLog = typeof auditLogs.$inferSelect;
export type AgentRun = typeof agentRuns.$inferSelect;
