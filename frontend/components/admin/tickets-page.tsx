"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Bot, MessageSquare, Ticket, User } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { PageContainer } from "@/components/layout/app-shell";
import { NativeSelect } from "@/components/shared/native-select";
import { PageHeader } from "@/components/shared/page-header";
import { Pagination } from "@/components/shared/pagination";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { PriorityBadge, TicketStatusBadge } from "@/components/shared/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatRelative } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { ticketsService, type TicketQuery } from "@/services/tickets";
import type { TicketPriority } from "@/types/api";

import { TicketControls } from "./ticket-controls";

type View = "unresolved" | "resolved" | "all";

export function AdminTicketsPage() {
  const [view, setView] = useState<View>("unresolved");
  const [priority, setPriority] = useState<TicketPriority | "all">("all");
  const [page, setPage] = useState(1);
  const query: TicketQuery = {
    page,
    limit: 20,
    unresolved: view === "unresolved" ? true : undefined,
    status: view === "resolved" ? "resolved" : undefined,
    priority: priority === "all" ? undefined : priority,
  };
  const tickets = useQuery({ queryKey: queryKeys.tickets.list(query), queryFn: () => ticketsService.list(query), placeholderData: keepPreviousData });

  return (
    <PageContainer className="max-w-7xl">
      <PageHeader
        title="Tickets"
        description="Follow-ups opened by customers and by the assistant, including escalations."
        actions={
          <>
            <NativeSelect
              aria-label="Show"
              value={view}
              onChange={(v) => {
                setView(v);
                setPage(1);
              }}
              options={[
                { value: "unresolved", label: "Unresolved" },
                { value: "resolved", label: "Resolved" },
                { value: "all", label: "All tickets" },
              ]}
            />
            <NativeSelect
              aria-label="Priority"
              value={priority}
              onChange={(v) => {
                setPriority(v);
                setPage(1);
              }}
              options={[
                { value: "all", label: "Any priority" },
                { value: "urgent", label: "Urgent" },
                { value: "high", label: "High" },
                { value: "medium", label: "Medium" },
                { value: "low", label: "Low" },
              ]}
            />
          </>
        }
      />

      {tickets.isPending ? (
        <ListSkeleton rows={6} />
      ) : tickets.isError ? (
        <ErrorState error={tickets.error} onRetry={() => void tickets.refetch()} />
      ) : tickets.data.data.length === 0 ? (
        <EmptyState icon={Ticket} title="No tickets here" description="Nothing matches these filters." />
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-20">Ticket</TableHead>
                  <TableHead>Issue</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>State</TableHead>
                  <TableHead>Update</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tickets.data.data.map((ticket) => (
                  <TableRow key={ticket.id} className="align-top">
                    <TableCell className="font-medium">#{ticket.id}</TableCell>
                    <TableCell className="max-w-md whitespace-normal">
                      <p className="line-clamp-2 text-sm">{ticket.issue}</p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          {ticket.source === "agent" ? <Bot className="size-3" /> : <User className="size-3" />}
                          {ticket.source === "agent" ? "Assistant" : "Customer"} · {formatRelative(ticket.createdAt)}
                        </span>
                        {ticket.conversationId && (
                          <Link href={`/admin/conversations/${ticket.conversationId}`} className="flex items-center gap-1 font-medium text-foreground hover:underline">
                            <MessageSquare className="size-3" /> Conversation
                          </Link>
                        )}
                      </p>
                    </TableCell>
                    <TableCell>
                      <Link href={`/admin/customers/${ticket.customer.id}`} className="text-sm font-medium hover:underline">
                        {ticket.customer.name}
                      </Link>
                      <p className="text-xs text-muted-foreground">{ticket.customer.email}</p>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <TicketStatusBadge status={ticket.status} />
                        <PriorityBadge priority={ticket.priority} />
                      </div>
                    </TableCell>
                    <TableCell>
                      <TicketControls ticket={ticket} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pagination pagination={tickets.data.pagination} onPageChange={setPage} />
        </div>
      )}
    </PageContainer>
  );
}
