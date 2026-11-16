/**
 * Shapes returned by the Node backend (/api/*). They mirror backend/src/db/schema.ts
 * and the services built on it; dates arrive as ISO strings.
 */

export type Role = "customer" | "admin";
export type OrderStatus = "pending" | "processing" | "shipped" | "delivered" | "cancelled";
export type ShipmentStatus = "label_created" | "in_transit" | "out_for_delivery" | "delivered" | "exception" | "cancelled";
export type RefundStatus = "pending" | "approved" | "rejected" | "processed";
export type ConversationStatus = "active" | "awaiting_approval" | "escalated" | "resolved";
export type TicketPriority = "low" | "medium" | "high" | "urgent";
export type TicketStatus = "open" | "in_progress" | "resolved" | "closed";
export type DocumentStatus = "pending" | "processing" | "ready" | "failed";

export type Pagination = { page: number; limit: number; total: number; totalPages: number };
export type Paginated<T> = { data: T[]; pagination: Pagination };

export type User = { id: number; name: string; email: string; role: Role; createdAt: string };
export type CustomerRef = { id: number; name: string; email: string };

export type Product = {
  id: number;
  name: string;
  description: string;
  category: string;
  price: number;
  stock: number;
};

export type OrderItem = { productId: number; name: string; quantity: number; unitPrice: number };
export type Order = {
  id: number;
  userId: number;
  status: OrderStatus;
  totalAmount: number;
  shippingAddress: string;
  createdAt: string;
  updatedAt: string;
};
export type OrderSummary = Order & { items: OrderItem[] };

export type ShipmentEvent = { status: string; description: string; location: string | null; timestamp: string };
export type Shipment = {
  carrier: string;
  trackingNumber: string;
  status: ShipmentStatus;
  estimatedDelivery: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  events: ShipmentEvent[];
};
export type OrderDetail = OrderSummary & { shipment: Shipment | null };
export type Tracking = { orderId: number; orderStatus: OrderStatus; summary: string; shipment: Shipment | null };

export type CancellationEligibility = {
  orderId: number;
  eligible: boolean;
  code: string;
  reason: string;
  orderStatus: OrderStatus;
  refundAmount: number | null;
  cancellableUntil: string | null;
};

export type Refund = {
  id: number;
  orderId: number;
  userId: number;
  amount: number;
  reason: string;
  status: RefundStatus;
  createdAt: string;
  updatedAt: string;
};

export type Ticket = {
  id: number;
  userId: number;
  conversationId: string | null;
  issue: string;
  priority: TicketPriority;
  status: TicketStatus;
  source: "agent" | "manual";
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
export type TicketWithCustomer = Ticket & { customer: CustomerRef };

export type Conversation = {
  id: string;
  userId: number;
  title: string;
  status: ConversationStatus;
  createdAt: string;
  updatedAt: string;
};
export type ConversationListItem = Conversation & { lastMessage: string | null };

export type Citation = {
  index?: number;
  documentId: string;
  filename: string;
  page?: number | null;
  chunkIndex?: number | null;
};

export type ApprovalRequest = {
  type: string;
  order_id?: number;
  items?: string[];
  refund_amount?: number | null;
  summary: string;
  decision?: "approved" | "declined";
};

export type MessageMetadata = {
  sources?: Citation[];
  interrupt?: ApprovalRequest;
  ticketId?: number | null;
  paused?: boolean;
  // Admin views only:
  intent?: string | null;
  confidence?: number | null;
  toolsUsed?: string[];
  usage?: { promptTokens: number; completionTokens: number };
  latencyMs?: number;
  escalated?: boolean;
  error?: string | null;
};

export type Message = {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | "system";
  content: string;
  metadata: MessageMetadata;
  createdAt: string;
};

export type KnowledgeDocument = {
  id: string;
  filename: string;
  documentType: string;
  mimeType: string;
  sizeBytes: number;
  processingStatus: DocumentStatus;
  chunkCount: number;
  error: string | null;
  uploadedBy: number | null;
  createdAt: string;
  updatedAt: string;
};

// ---- Admin -----------------------------------------------------------------------

export type AdminConversation = Conversation & { customer: CustomerRef; messageCount: number };
export type AdminConversationDetail = Conversation & { customer: CustomerRef; messages: Message[]; tickets: Ticket[] };

export type AdminCustomer = CustomerRef & { createdAt: string; orderCount: number; totalSpent: number; openTickets: number };
export type AdminCustomerDetail = User & {
  orders: Order[];
  tickets: Ticket[];
  refunds: Refund[];
  conversations: Conversation[];
};

export type Metrics = {
  rangeDays: number;
  since: string;
  tickets: {
    total: number;
    unresolved: number;
    resolved: number;
    resolutionRate: number;
    avgResolutionHours: number | null;
    byStatus: Partial<Record<TicketStatus, number>>;
    byPriority: Partial<Record<TicketPriority, number>>;
  };
  conversations: {
    total: number;
    escalated: number;
    escalationRate: number;
    byStatus: Partial<Record<ConversationStatus, number>>;
  };
  agent: {
    runs: number;
    avgLatencyMs: number | null;
    p95LatencyMs: number | null;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    errorRate: number;
    escalationRate: number;
    intents: { intent: string; count: number }[];
    daily: { day: string; runs: number; tokens: number; avgLatencyMs: number }[];
  };
};
