"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowRight, MessageSquare, Package, Ticket } from "lucide-react";
import Link from "next/link";

import { PageContainer } from "@/components/layout/app-shell";
import { itemsSummary } from "@/components/orders/order-items";
import { PageHeader } from "@/components/shared/page-header";
import { ConversationStatusBadge, OrderStatusBadge, TicketStatusBadge } from "@/components/shared/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentUser } from "@/hooks/use-current-user";
import { formatDate, formatMoney, formatRelative } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { conversationsService } from "@/services/conversations";
import { ordersService } from "@/services/orders";
import { ticketsService } from "@/services/tickets";

function SectionLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}>
      {children} <ArrowRight />
    </Link>
  );
}

const Loading = () => (
  <div className="space-y-2">
    <Skeleton className="h-12 w-full" />
    <Skeleton className="h-12 w-full" />
  </div>
);

export function CustomerDashboard() {
  const { data: user } = useCurrentUser();
  const ordersQuery = { limit: 4 };
  const ticketsQuery = { limit: 3, unresolved: true };
  const chatsQuery = { limit: 3 };
  const orders = useQuery({ queryKey: queryKeys.orders.list(ordersQuery), queryFn: () => ordersService.list(ordersQuery) });
  const tickets = useQuery({ queryKey: queryKeys.tickets.list(ticketsQuery), queryFn: () => ticketsService.list(ticketsQuery) });
  const chats = useQuery({ queryKey: queryKeys.conversations.list(chatsQuery), queryFn: () => conversationsService.list(chatsQuery) });

  return (
    <PageContainer>
      <PageHeader title={user ? `Hi, ${user.name.split(" ")[0]}` : "Welcome"} description="Here's what's happening with your account." />

      <Card className="bg-primary text-primary-foreground">
        <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <p className="text-lg font-semibold">Need help with something?</p>
            <p className="text-sm text-primary-foreground/80">
              Our assistant can track orders, explain our policies, cancel orders that haven&apos;t shipped and check refunds, any time.
            </p>
          </div>
          <Link href="/chat" className={cn(buttonVariants({ variant: "secondary" }), "shrink-0")}>
            <MessageSquare /> Start a chat
          </Link>
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="lg:row-span-2">
          <CardHeader>
            <CardTitle>Recent orders</CardTitle>
            <CardAction>
              <SectionLink href="/orders">All orders</SectionLink>
            </CardAction>
          </CardHeader>
          <CardContent>
            {orders.isPending ? (
              <Loading />
            ) : orders.data?.data.length ? (
              <ul className="divide-y">
                {orders.data.data.map((order) => (
                  <li key={order.id}>
                    <Link href={`/orders/${order.id}`} className="flex items-center gap-3 py-3 hover:opacity-80">
                      <Package className="size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">Order #{order.id}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {formatDate(order.createdAt)} · {itemsSummary(order.items)}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span className="text-sm tabular-nums">{formatMoney(order.totalAmount)}</span>
                        <OrderStatusBadge status={order.status} />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No orders yet.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Open tickets</CardTitle>
            <CardDescription>{tickets.data ? `${tickets.data.pagination.total} open` : " "}</CardDescription>
            <CardAction>
              <SectionLink href="/tickets">All tickets</SectionLink>
            </CardAction>
          </CardHeader>
          <CardContent>
            {tickets.isPending ? (
              <Loading />
            ) : tickets.data?.data.length ? (
              <ul className="space-y-3">
                {tickets.data.data.map((ticket) => (
                  <li key={ticket.id} className="flex items-start gap-3">
                    <Ticket className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm">{ticket.issue}</p>
                      <p className="text-xs text-muted-foreground">#{ticket.id} · {formatRelative(ticket.createdAt)}</p>
                    </div>
                    <TicketStatusBadge status={ticket.status} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing open. 🎉</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent conversations</CardTitle>
            <CardAction>
              <SectionLink href="/chat">Support chat</SectionLink>
            </CardAction>
          </CardHeader>
          <CardContent>
            {chats.isPending ? (
              <Loading />
            ) : chats.data?.data.length ? (
              <ul className="space-y-3">
                {chats.data.data.map((chat) => (
                  <li key={chat.id}>
                    <Link href={`/chat/${chat.id}`} className="flex items-start gap-3 hover:opacity-80">
                      <MessageSquare className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm">{chat.title}</p>
                        <p className="text-xs text-muted-foreground">{formatRelative(chat.updatedAt)}</p>
                      </div>
                      {chat.status !== "active" && <ConversationStatusBadge status={chat.status} />}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No conversations yet.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  );
}
