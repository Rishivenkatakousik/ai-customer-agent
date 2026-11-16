"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, MessageSquare, ReceiptText } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/shared/page-header";
import { ErrorState, ListSkeleton } from "@/components/shared/states";
import { OrderStatusBadge, RefundStatusBadge } from "@/components/shared/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { ordersService, refundsService } from "@/services/orders";

import { CancelOrderButton, RequestRefundButton } from "./order-actions";
import { OrderItemsTable } from "./order-items";
import { TrackingTimeline } from "./tracking-timeline";

export function OrderDetailPage() {
  const id = Number(useParams<{ id: string }>().id);
  const valid = Number.isInteger(id) && id > 0;

  const order = useQuery({ queryKey: queryKeys.orders.detail(id), queryFn: () => ordersService.get(id), enabled: valid });
  const tracking = useQuery({ queryKey: queryKeys.orders.tracking(id), queryFn: () => ordersService.tracking(id), enabled: order.isSuccess });
  const eligibility = useQuery({
    queryKey: queryKeys.orders.eligibility(id),
    queryFn: () => ordersService.cancellationEligibility(id),
    enabled: order.isSuccess,
  });
  const refunds = useQuery({
    queryKey: queryKeys.refunds.list({ orderId: id }),
    queryFn: () => refundsService.list({ orderId: id }),
    enabled: order.isSuccess,
  });

  const back = (
    <Link href="/orders" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-ml-2")}>
      <ArrowLeft /> All orders
    </Link>
  );

  if (!valid || order.isError) {
    return (
      <PageContainer>
        {back}
        <ErrorState error={order.error ?? new Error("Order not found")} />
      </PageContainer>
    );
  }
  if (order.isPending) {
    return (
      <PageContainer>
        {back}
        <ListSkeleton rows={3} />
      </PageContainer>
    );
  }

  const data = order.data;
  const activeRefund = refunds.data?.some((r) => r.status !== "rejected");
  const canRefund = data.status === "delivered" && refunds.isSuccess && !activeRefund;

  return (
    <PageContainer>
      {back}
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            Order #{data.id} <OrderStatusBadge status={data.status} />
          </span>
        }
        description={`Placed ${formatDateTime(data.createdAt)}`}
        actions={
          <>
            {eligibility.data?.eligible && <CancelOrderButton orderId={data.id} refundAmount={eligibility.data.refundAmount} />}
            {canRefund && <RequestRefundButton orderId={data.id} total={data.totalAmount} />}
            <Link href="/chat" className={buttonVariants({ variant: "outline" })}>
              <MessageSquare /> Ask support
            </Link>
          </>
        }
      />

      {eligibility.data && !eligibility.data.eligible && data.status !== "cancelled" && data.status !== "delivered" && (
        <p className="rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">{eligibility.data.reason}</p>
      )}
      {eligibility.data?.eligible && eligibility.data.cancellableUntil && (
        <p className="rounded-lg bg-muted/60 p-3 text-sm text-muted-foreground">
          You can cancel this order until {formatDateTime(eligibility.data.cancellableUntil)}.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-3">
          <Card>
            <CardHeader>
              <CardTitle>Items</CardTitle>
            </CardHeader>
            <CardContent>
              <OrderItemsTable items={data.items} total={data.totalAmount} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Delivery</CardTitle>
              <CardDescription>{data.shippingAddress}</CardDescription>
            </CardHeader>
            <CardContent>
              {tracking.data ? <TrackingTimeline tracking={tracking.data} /> : <Skeleton className="h-24 w-full" />}
            </CardContent>
          </Card>
        </div>

        <Card className="h-fit lg:col-span-2">
          <CardHeader>
            <CardTitle>Refunds</CardTitle>
            <CardDescription>Refunds are paid to your original payment method within 5–7 business days of approval.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {refunds.isPending && <Skeleton className="h-16 w-full" />}
            {refunds.data?.length === 0 && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <ReceiptText className="size-4" /> No refunds for this order.
              </p>
            )}
            {refunds.data?.map((refund) => (
              <div key={refund.id} className="space-y-1 rounded-lg border p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">Refund #{refund.id}</span>
                  <RefundStatusBadge status={refund.status} />
                </div>
                <p className="text-muted-foreground">{refund.reason}</p>
                <p className="flex justify-between text-muted-foreground">
                  <span>Requested {formatDate(refund.createdAt)}</span>
                  <span className="font-medium text-foreground tabular-nums">{formatMoney(refund.amount)}</span>
                </p>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  );
}
