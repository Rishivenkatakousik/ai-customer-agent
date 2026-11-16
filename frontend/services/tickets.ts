import { apiFetch } from "@/lib/api-client";
import type { Paginated, Ticket, TicketPriority, TicketStatus, TicketWithCustomer } from "@/types/api";

export type TicketQuery = {
  page?: number;
  limit?: number;
  status?: TicketStatus;
  priority?: TicketPriority;
  unresolved?: boolean;
};

export const ticketsService = {
  list: (query: TicketQuery) => apiFetch<Paginated<TicketWithCustomer>>("/api/tickets", { query }),
  get: (id: number) => apiFetch<{ data: TicketWithCustomer }>(`/api/tickets/${id}`).then((r) => r.data),
  create: (input: { issue: string; priority?: TicketPriority; conversationId?: string }) =>
    apiFetch<{ data: Ticket }>("/api/tickets", { method: "POST", body: input }).then((r) => r.data),
  /** Admin only. */
  update: (id: number, input: { status?: TicketStatus; priority?: TicketPriority }) =>
    apiFetch<{ data: Ticket }>(`/api/tickets/${id}`, { method: "PATCH", body: input }).then((r) => r.data),
};
