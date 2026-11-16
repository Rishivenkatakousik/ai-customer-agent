/** Every TanStack Query key in one place, so invalidation always hits what it means to. */
export const queryKeys = {
  me: ["me"] as const,
  orders: {
    all: ["orders"] as const,
    list: (query: object) => ["orders", "list", query] as const,
    detail: (id: number) => ["orders", "detail", id] as const,
    tracking: (id: number) => ["orders", "tracking", id] as const,
    eligibility: (id: number) => ["orders", "eligibility", id] as const,
  },
  refunds: {
    all: ["refunds"] as const,
    list: (query: object) => ["refunds", "list", query] as const,
  },
  tickets: {
    all: ["tickets"] as const,
    list: (query: object) => ["tickets", "list", query] as const,
  },
  conversations: {
    all: ["conversations"] as const,
    list: (query: object) => ["conversations", "list", query] as const,
    messages: (id: string) => ["conversations", "messages", id] as const,
  },
  knowledge: ["knowledge"] as const,
  admin: {
    all: ["admin"] as const,
    conversations: (query: object) => ["admin", "conversations", query] as const,
    conversation: (id: string) => ["admin", "conversation", id] as const,
    customers: (query: object) => ["admin", "customers", query] as const,
    customer: (id: number) => ["admin", "customer", id] as const,
    metrics: (days: number) => ["admin", "metrics", days] as const,
  },
};
