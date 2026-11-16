"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight, Package } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { PageContainer } from "@/components/layout/app-shell";
import { NativeSelect } from "@/components/shared/native-select";
import { PageHeader } from "@/components/shared/page-header";
import { Pagination } from "@/components/shared/pagination";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { OrderStatusBadge } from "@/components/shared/status-badge";
import { formatDate, formatMoney } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { ordersService } from "@/services/orders";
import type { OrderStatus } from "@/types/api";

import { itemsSummary } from "./order-items";

const STATUS_OPTIONS: { value: OrderStatus | "all"; label: string }[] = [
  { value: "all", label: "All orders" },
  { value: "pending", label: "Pending" },
  { value: "processing", label: "Processing" },
  { value: "shipped", label: "Shipped" },
  { value: "delivered", label: "Delivered" },
  { value: "cancelled", label: "Cancelled" },
];

export function OrdersPage() {
  const [status, setStatus] = useState<OrderStatus | "all">("all");
  const [page, setPage] = useState(1);
  const query = { page, limit: 10, status: status === "all" ? undefined : status };
  const orders = useQuery({
    queryKey: queryKeys.orders.list(query),
    queryFn: () => ordersService.list(query),
    placeholderData: keepPreviousData,
  });

  return (
    <PageContainer>
      <PageHeader
        title="Orders"
        description="Track deliveries, cancel orders that haven't shipped and request refunds."
        actions={
          <NativeSelect
            aria-label="Filter by status"
            value={status}
            options={STATUS_OPTIONS}
            onChange={(value) => {
              setStatus(value);
              setPage(1);
            }}
          />
        }
      />

      {orders.isPending ? (
        <ListSkeleton rows={5} />
      ) : orders.isError ? (
        <ErrorState error={orders.error} onRetry={() => void orders.refetch()} />
      ) : orders.data.data.length === 0 ? (
        <EmptyState icon={Package} title="No orders found" description={status === "all" ? "You haven't placed any orders yet." : "No orders with this status."} />
      ) : (
        <div className="space-y-4">
          <ul className="divide-y rounded-xl border bg-card">
            {orders.data.data.map((order) => (
              <li key={order.id}>
                <Link href={`/orders/${order.id}`} className="flex items-center gap-4 p-4 transition-colors hover:bg-muted/50">
                  <div className="hidden size-10 shrink-0 items-center justify-center rounded-lg bg-muted sm:flex">
                    <Package className="size-5 text-muted-foreground" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">Order #{order.id}</span>
                      <OrderStatusBadge status={order.status} />
                    </div>
                    <p className="truncate text-sm text-muted-foreground">
                      {formatDate(order.createdAt)} · {itemsSummary(order.items)}
                    </p>
                  </div>
                  <span className="shrink-0 font-medium tabular-nums">{formatMoney(order.totalAmount)}</span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
          <Pagination pagination={orders.data.pagination} onPageChange={setPage} />
        </div>
      )}
    </PageContainer>
  );
}
