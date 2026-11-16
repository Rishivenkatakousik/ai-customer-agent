"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { MessagesSquare } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/shared/page-header";
import { Pagination } from "@/components/shared/pagination";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { ConversationStatusBadge } from "@/components/shared/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatRelative } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { adminService } from "@/services/admin";
import type { ConversationStatus } from "@/types/api";

type Filter = ConversationStatus | "all";

export function AdminConversationsPage() {
  const router = useRouter();
  const [status, setStatus] = useState<Filter>("all");
  const [page, setPage] = useState(1);
  const query = { page, limit: 20, status: status === "all" ? undefined : status };
  const conversations = useQuery({
    queryKey: queryKeys.admin.conversations(query),
    queryFn: () => adminService.conversations(query),
    placeholderData: keepPreviousData,
  });

  return (
    <PageContainer className="max-w-7xl">
      <PageHeader title="Conversations" description="Every customer conversation with the assistant, newest activity first." />
      <Tabs
        value={status}
        onValueChange={(value) => {
          setStatus(value as Filter);
          setPage(1);
        }}
      >
        <TabsList className="flex-wrap">
          <TabsTrigger value="all">All</TabsTrigger>
          <TabsTrigger value="escalated">Escalated</TabsTrigger>
          <TabsTrigger value="awaiting_approval">Awaiting approval</TabsTrigger>
          <TabsTrigger value="active">Active</TabsTrigger>
          <TabsTrigger value="resolved">Resolved</TabsTrigger>
        </TabsList>
      </Tabs>

      {conversations.isPending ? (
        <ListSkeleton rows={6} />
      ) : conversations.isError ? (
        <ErrorState error={conversations.error} onRetry={() => void conversations.refetch()} />
      ) : conversations.data.data.length === 0 ? (
        <EmptyState icon={MessagesSquare} title="No conversations" description="Nothing matches this filter." />
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Conversation</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Messages</TableHead>
                  <TableHead className="text-right">Last activity</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {conversations.data.data.map((c) => (
                  <TableRow key={c.id} className="cursor-pointer" onClick={() => router.push(`/admin/conversations/${c.id}`)}>
                    <TableCell className="max-w-xs">
                      <Link href={`/admin/conversations/${c.id}`} className="block truncate font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
                        {c.title}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <p className="text-sm">{c.customer.name}</p>
                      <p className="text-xs text-muted-foreground">{c.customer.email}</p>
                    </TableCell>
                    <TableCell>
                      <ConversationStatusBadge status={c.status} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.messageCount}</TableCell>
                    <TableCell className="text-right text-sm text-muted-foreground">{formatRelative(c.updatedAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <Pagination pagination={conversations.data.pagination} onPageChange={setPage} />
        </div>
      )}
    </PageContainer>
  );
}
