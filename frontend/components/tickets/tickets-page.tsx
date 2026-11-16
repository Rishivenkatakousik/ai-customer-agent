"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Bot, MessageSquare, Ticket } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/shared/page-header";
import { Pagination } from "@/components/shared/pagination";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { PriorityBadge, TicketStatusBadge } from "@/components/shared/status-badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatDate, formatRelative } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { ticketsService } from "@/services/tickets";

import { NewTicketDialog } from "./new-ticket-dialog";

export function TicketsPage() {
  const [view, setView] = useState<"open" | "all">("open");
  const [page, setPage] = useState(1);
  const query = { page, limit: 10, unresolved: view === "open" ? true : undefined };
  const tickets = useQuery({
    queryKey: queryKeys.tickets.list(query),
    queryFn: () => ticketsService.list(query),
    placeholderData: keepPreviousData,
  });

  return (
    <PageContainer>
      <PageHeader title="Support tickets" description="Problems our team is following up on for you." actions={<NewTicketDialog />} />

      <Tabs
        value={view}
        onValueChange={(value) => {
          setView(value as "open" | "all");
          setPage(1);
        }}
      >
        <TabsList>
          <TabsTrigger value="open">Open</TabsTrigger>
          <TabsTrigger value="all">All</TabsTrigger>
        </TabsList>
      </Tabs>

      {tickets.isPending ? (
        <ListSkeleton />
      ) : tickets.isError ? (
        <ErrorState error={tickets.error} onRetry={() => void tickets.refetch()} />
      ) : tickets.data.data.length === 0 ? (
        <EmptyState
          icon={Ticket}
          title={view === "open" ? "No open tickets" : "No tickets yet"}
          description="If something needs a person's attention, open a ticket or ask in the support chat."
        />
      ) : (
        <div className="space-y-4">
          <ul className="space-y-3">
            {tickets.data.data.map((ticket) => (
              <li key={ticket.id} className="space-y-2 rounded-xl border bg-card p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">Ticket #{ticket.id}</span>
                  <TicketStatusBadge status={ticket.status} />
                  <PriorityBadge priority={ticket.priority} />
                  <span className="ml-auto text-xs text-muted-foreground">Opened {formatRelative(ticket.createdAt)}</span>
                </div>
                <p className="text-sm whitespace-pre-wrap">{ticket.issue}</p>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  {ticket.source === "agent" && (
                    <span className="flex items-center gap-1">
                      <Bot className="size-3.5" /> Opened by the support assistant
                    </span>
                  )}
                  {ticket.resolvedAt && <span>Resolved {formatDate(ticket.resolvedAt)}</span>}
                  {ticket.conversationId && (
                    <Link href={`/chat/${ticket.conversationId}`} className="flex items-center gap-1 font-medium text-foreground hover:underline">
                      <MessageSquare className="size-3.5" /> View conversation
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <Pagination pagination={tickets.data.pagination} onPageChange={setPage} />
        </div>
      )}
    </PageContainer>
  );
}
