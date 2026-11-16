"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowRight, BookOpen, Bot, Clock, Headset, Ticket } from "lucide-react";
import Link from "next/link";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/shared/page-header";
import { StatCard } from "@/components/shared/stat-card";
import { PriorityBadge, TicketStatusBadge } from "@/components/shared/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDuration, formatNumber, formatPercent, formatRelative } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { adminService } from "@/services/admin";
import { knowledgeService } from "@/services/knowledge";
import { ticketsService } from "@/services/tickets";

const More = ({ href }: { href: string }) => (
  <Link href={href} className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}>
    View all <ArrowRight />
  </Link>
);

export function AdminOverviewPage() {
  const escalatedQuery = { limit: 5, status: "escalated" as const };
  const ticketsQuery = { limit: 6, unresolved: true };
  const metrics = useQuery({ queryKey: queryKeys.admin.metrics(7), queryFn: () => adminService.metrics(7) });
  const escalated = useQuery({ queryKey: queryKeys.admin.conversations(escalatedQuery), queryFn: () => adminService.conversations(escalatedQuery) });
  const tickets = useQuery({ queryKey: queryKeys.tickets.list(ticketsQuery), queryFn: () => ticketsService.list(ticketsQuery) });
  const documents = useQuery({ queryKey: queryKeys.knowledge, queryFn: knowledgeService.list });

  const m = metrics.data;
  const failedDocs = documents.data?.filter((d) => d.processingStatus === "failed").length ?? 0;

  return (
    <PageContainer className="max-w-7xl">
      <PageHeader title="Overview" description="The last 7 days of support activity and what needs attention." />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {m ? (
          <>
            <StatCard icon={Bot} label="Assistant replies" value={formatNumber(m.agent.runs)} hint={`${formatNumber(m.conversations.total)} new conversations`} />
            <StatCard icon={Headset} label="Escalation rate" value={formatPercent(m.agent.escalationRate)} hint={`${m.conversations.escalated} conversations with the team`} />
            <StatCard icon={Ticket} label="Unresolved tickets" value={formatNumber(m.tickets.unresolved)} hint={`of ${m.tickets.total} opened this week`} />
            <StatCard icon={Clock} label="Avg response time" value={formatDuration(m.agent.avgLatencyMs)} hint={`p95 ${formatDuration(m.agent.p95LatencyMs)}`} />
          </>
        ) : (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28 rounded-xl" />)
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Escalated conversations</CardTitle>
            <CardDescription>Waiting for a person. The assistant stays out of these.</CardDescription>
            <CardAction><More href="/admin/conversations" /></CardAction>
          </CardHeader>
          <CardContent>
            {escalated.isPending ? (
              <Skeleton className="h-24 w-full" />
            ) : escalated.data?.data.length ? (
              <ul className="divide-y">
                {escalated.data.data.map((c) => (
                  <li key={c.id}>
                    <Link href={`/admin/conversations/${c.id}`} className="flex items-center justify-between gap-3 py-2.5 hover:opacity-80">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{c.title}</p>
                        <p className="text-xs text-muted-foreground">{c.customer.name}</p>
                      </div>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatRelative(c.updatedAt)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing escalated right now.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Unresolved tickets</CardTitle>
            <CardDescription>{tickets.data ? `${tickets.data.pagination.total} open or in progress` : " "}</CardDescription>
            <CardAction><More href="/admin/tickets" /></CardAction>
          </CardHeader>
          <CardContent>
            {tickets.isPending ? (
              <Skeleton className="h-24 w-full" />
            ) : tickets.data?.data.length ? (
              <ul className="divide-y">
                {tickets.data.data.map((t) => (
                  <li key={t.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm">{t.issue}</p>
                      <p className="text-xs text-muted-foreground">#{t.id} · {t.customer.name} · {formatRelative(t.createdAt)}</p>
                    </div>
                    <div className="flex shrink-0 gap-1.5">
                      <PriorityBadge priority={t.priority} />
                      <TicketStatusBadge status={t.status} />
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">All caught up.</p>
            )}
          </CardContent>
        </Card>
      </div>

      {documents.data && (documents.data.length === 0 || failedDocs > 0) && (
        <Link href="/admin/knowledge" className="flex items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-900 dark:bg-amber-950/30">
          <BookOpen className="size-5 shrink-0" />
          <span className="flex-1">
            {documents.data.length === 0
              ? "The knowledge base is empty, so the assistant cannot answer policy questions. Upload your policies."
              : `${failedDocs} knowledge-base document${failedDocs === 1 ? "" : "s"} failed to process.`}
          </span>
          <ArrowRight className="size-4" />
        </Link>
      )}
    </PageContainer>
  );
}
