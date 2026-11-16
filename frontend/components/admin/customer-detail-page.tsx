"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { toast } from "sonner";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/shared/page-header";
import { ErrorState, ListSkeleton } from "@/components/shared/states";
import { StatCard } from "@/components/shared/stat-card";
import {
  ConversationStatusBadge,
  OrderStatusBadge,
  PriorityBadge,
  RefundStatusBadge,
  TicketStatusBadge,
} from "@/components/shared/status-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { errorMessage } from "@/lib/api-client";
import { formatDate, formatMoney, formatRelative } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { adminService } from "@/services/admin";
import type { Refund, RefundStatus } from "@/types/api";

import { TicketControls } from "./ticket-controls";

const NEXT_STEPS: Record<RefundStatus, { status: Exclude<RefundStatus, "pending">; label: string; variant: "default" | "outline" | "destructive" }[]> = {
  pending: [
    { status: "approved", label: "Approve", variant: "default" },
    { status: "rejected", label: "Reject", variant: "destructive" },
  ],
  approved: [{ status: "processed", label: "Mark as paid", variant: "outline" }],
  rejected: [],
  processed: [],
};

function RefundActions({ refund, customerId }: { refund: Refund; customerId: number }) {
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (status: Exclude<RefundStatus, "pending">) => adminService.updateRefund(refund.id, status),
    onSuccess: (updated) => {
      toast.success(`Refund #${updated.id} is now ${updated.status}`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.admin.customer(customerId) });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const steps = NEXT_STEPS[refund.status];
  if (steps.length === 0) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <div className="flex justify-end gap-2">
      {steps.map((step) => (
        <Button key={step.status} size="sm" variant={step.variant} disabled={update.isPending} onClick={() => update.mutate(step.status)}>
          {step.label}
        </Button>
      ))}
    </div>
  );
}

export function AdminCustomerDetailPage() {
  const id = Number(useParams<{ id: string }>().id);
  const customer = useQuery({ queryKey: queryKeys.admin.customer(id), queryFn: () => adminService.customer(id), enabled: id > 0 });

  const back = (
    <Link href="/admin/customers" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-ml-2")}>
      <ArrowLeft /> Customers
    </Link>
  );
  if (customer.isPending) return <PageContainer>{back}<ListSkeleton rows={4} /></PageContainer>;
  if (customer.isError) return <PageContainer>{back}<ErrorState error={customer.error} onRetry={() => void customer.refetch()} /></PageContainer>;

  const c = customer.data;
  const spent = c.orders.filter((o) => o.status !== "cancelled").reduce((sum, o) => sum + o.totalAmount, 0);
  const pendingRefunds = c.refunds.filter((r) => r.status === "pending").length;
  const openTickets = c.tickets.filter((t) => t.status === "open" || t.status === "in_progress").length;

  return (
    <PageContainer className="max-w-7xl">
      {back}
      <PageHeader title={c.name} description={`${c.email} · customer since ${formatDate(c.createdAt)}`} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Recent orders" value={c.orders.length} hint="Up to the last 10" />
        <StatCard label="Spent on recent orders" value={formatMoney(spent)} hint="Excluding cancelled" />
        <StatCard label="Refunds to review" value={pendingRefunds} />
        <StatCard label="Open tickets" value={openTickets} />
      </div>

      <Tabs defaultValue="orders">
        <TabsList className="flex-wrap">
          <TabsTrigger value="orders">Orders</TabsTrigger>
          <TabsTrigger value="refunds">Refunds{pendingRefunds ? ` (${pendingRefunds})` : ""}</TabsTrigger>
          <TabsTrigger value="tickets">Tickets</TabsTrigger>
          <TabsTrigger value="conversations">Conversations</TabsTrigger>
        </TabsList>

        <TabsContent value="orders" className="rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Order</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Placed</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {c.orders.map((o) => (
                <TableRow key={o.id}>
                  <TableCell className="font-medium">#{o.id}</TableCell>
                  <TableCell><OrderStatusBadge status={o.status} /></TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(o.createdAt)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(o.totalAmount)}</TableCell>
                </TableRow>
              ))}
              {c.orders.length === 0 && <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">No orders.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </TabsContent>

        <TabsContent value="refunds" className="rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Refund</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead className="text-right">Review</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {c.refunds.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <p className="font-medium">#{r.id}</p>
                    <p className="text-xs text-muted-foreground">Order #{r.orderId} · {formatDate(r.createdAt)}</p>
                  </TableCell>
                  <TableCell className="max-w-xs whitespace-normal text-sm">{r.reason}</TableCell>
                  <TableCell><RefundStatusBadge status={r.status} /></TableCell>
                  <TableCell className="text-right tabular-nums">{formatMoney(r.amount)}</TableCell>
                  <TableCell className="text-right"><RefundActions refund={r} customerId={c.id} /></TableCell>
                </TableRow>
              ))}
              {c.refunds.length === 0 && <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">No refunds.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </TabsContent>

        <TabsContent value="tickets" className="space-y-3">
          {c.tickets.length === 0 && <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No tickets.</p>}
          {c.tickets.map((t) => (
            <div key={t.id} className="flex flex-col gap-3 rounded-xl border bg-card p-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">#{t.id}</span>
                  <TicketStatusBadge status={t.status} />
                  <PriorityBadge priority={t.priority} />
                  <span className="text-xs text-muted-foreground">{formatRelative(t.createdAt)}</span>
                </div>
                <p className="text-sm">{t.issue}</p>
              </div>
              <TicketControls ticket={t} />
            </div>
          ))}
        </TabsContent>

        <TabsContent value="conversations" className="divide-y rounded-xl border bg-card">
          {c.conversations.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No conversations.</p>}
          {c.conversations.map((conv) => (
            <Link key={conv.id} href={`/admin/conversations/${conv.id}`} className="flex items-center justify-between gap-3 p-4 hover:bg-muted/50">
              <span className="truncate text-sm font-medium">{conv.title}</span>
              <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                <ConversationStatusBadge status={conv.status} /> {formatRelative(conv.updatedAt)}
              </span>
            </Link>
          ))}
        </TabsContent>
      </Tabs>
    </PageContainer>
  );
}
