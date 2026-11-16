import { apiFetch } from "@/lib/api-client";
import type {
  AdminConversation,
  AdminConversationDetail,
  AdminCustomer,
  AdminCustomerDetail,
  ConversationStatus,
  Metrics,
  Paginated,
  Refund,
  RefundStatus,
} from "@/types/api";

export const adminService = {
  conversations: (query: { page?: number; limit?: number; status?: ConversationStatus; userId?: number }) =>
    apiFetch<Paginated<AdminConversation>>("/api/admin/conversations", { query }),
  conversation: (id: string) =>
    apiFetch<{ data: AdminConversationDetail }>(`/api/admin/conversations/${id}`).then((r) => r.data),
  customers: (query: { page?: number; limit?: number; search?: string }) =>
    apiFetch<Paginated<AdminCustomer>>("/api/admin/customers", { query }),
  customer: (id: number) => apiFetch<{ data: AdminCustomerDetail }>(`/api/admin/customers/${id}`).then((r) => r.data),
  metrics: (days: number) => apiFetch<{ data: Metrics }>("/api/admin/metrics", { query: { days } }).then((r) => r.data),
  updateRefund: (id: number, status: Exclude<RefundStatus, "pending">) =>
    apiFetch<{ data: Refund }>(`/api/admin/refunds/${id}`, { method: "PATCH", body: { status } }).then((r) => r.data),
};
