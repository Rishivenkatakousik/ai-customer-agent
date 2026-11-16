import { apiFetch, newIdempotencyKey } from "@/lib/api-client";
import type {
  CancellationEligibility,
  Order,
  OrderDetail,
  OrderStatus,
  OrderSummary,
  Paginated,
  Refund,
  Tracking,
} from "@/types/api";

export const ordersService = {
  list: (query: { page?: number; limit?: number; status?: OrderStatus }) =>
    apiFetch<Paginated<OrderSummary>>("/api/orders", { query }),
  get: (id: number) => apiFetch<{ data: OrderDetail }>(`/api/orders/${id}`).then((r) => r.data),
  tracking: (id: number) => apiFetch<{ data: Tracking }>(`/api/orders/${id}/tracking`).then((r) => r.data),
  cancellationEligibility: (id: number) =>
    apiFetch<{ data: CancellationEligibility }>(`/api/orders/${id}/cancellation-eligibility`).then((r) => r.data),
  /** `idempotencyKey` should be created once per attempt, so a retried click cannot cancel twice. */
  cancel: (id: number, reason: string, idempotencyKey = newIdempotencyKey()) =>
    apiFetch<{ data: { order: Order; refund: Refund } }>(`/api/orders/${id}/cancel`, {
      method: "POST",
      body: { reason },
      headers: { "Idempotency-Key": idempotencyKey },
    }).then((r) => r.data),
};

export const refundsService = {
  list: (query: { orderId?: number } = {}) => apiFetch<{ data: Refund[] }>("/api/refunds", { query }).then((r) => r.data),
  create: (input: { orderId: number; reason: string; amount?: number }, idempotencyKey = newIdempotencyKey()) =>
    apiFetch<{ data: Refund }>("/api/refunds", {
      method: "POST",
      body: input,
      headers: { "Idempotency-Key": idempotencyKey },
    }).then((r) => r.data),
};
