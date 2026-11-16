"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, Bot, Clock, Coins, Headset, MessagesSquare, Ticket, TimerReset } from "lucide-react";
import { useState } from "react";

import { PageContainer } from "@/components/layout/app-shell";
import { NativeSelect } from "@/components/shared/native-select";
import { PageHeader } from "@/components/shared/page-header";
import { ErrorState, ListSkeleton } from "@/components/shared/states";
import { StatCard } from "@/components/shared/stat-card";
import { formatCompact, formatDuration, formatNumber, formatPercent, humanize } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { adminService } from "@/services/admin";
import type { Metrics } from "@/types/api";

import { CategoryBarChart, DailyBarChart, DailyLineChart, type Datum } from "./charts";

const RANGES = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
] as const;

/** One entry per calendar day in the range (days without runs count as zero), so the time axis has no gaps. */
function dailySeries(metrics: Metrics, pick: (d: Metrics["agent"]["daily"][number]) => number): Datum[] {
  const byDay = new Map(metrics.agent.daily.map((d) => [d.day, d]));
  const out: Datum[] = [];
  const day = new Date(metrics.since);
  day.setUTCHours(0, 0, 0, 0);
  const end = new Date();
  while (day <= end) {
    const key = day.toISOString().slice(0, 10);
    const entry = byDay.get(key);
    out.push({
      label: day.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
      value: entry ? pick(entry) : 0,
    });
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return out;
}

const fromRecord = (record: Partial<Record<string, number>>): Datum[] =>
  Object.entries(record).map(([key, value]) => ({ label: humanize(key), value: value ?? 0 }));

export function AdminMetricsPage() {
  const [days, setDays] = useState<(typeof RANGES)[number]["value"]>("30");
  const metrics = useQuery({
    queryKey: queryKeys.admin.metrics(Number(days)),
    queryFn: () => adminService.metrics(Number(days)),
    placeholderData: keepPreviousData,
  });

  return (
    <PageContainer className="max-w-7xl">
      <PageHeader
        title="Agent performance"
        description="How the assistant is handling conversations, and what reaches the support team."
        actions={<NativeSelect aria-label="Time range" value={days} onChange={setDays} options={[...RANGES]} />}
      />
      {metrics.isPending ? (
        <ListSkeleton rows={4} />
      ) : metrics.isError ? (
        <ErrorState error={metrics.error} onRetry={() => void metrics.refetch()} />
      ) : (
        <MetricsBody metrics={metrics.data} />
      )}
    </PageContainer>
  );
}

function MetricsBody({ metrics }: { metrics: Metrics }) {
  const { agent, tickets, conversations } = metrics;
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard icon={Bot} label="Assistant replies" value={formatNumber(agent.runs)} hint={`${formatNumber(conversations.total)} conversations`} />
        <StatCard icon={Clock} label="Response time" value={formatDuration(agent.avgLatencyMs)} hint={`p95 ${formatDuration(agent.p95LatencyMs)}`} />
        <StatCard icon={Headset} label="Escalated to a person" value={formatPercent(agent.escalationRate)} hint="of assistant replies" />
        <StatCard icon={AlertTriangle} label="Failed replies" value={formatPercent(agent.errorRate)} hint="fell back to an apology" />
        <StatCard icon={Coins} label="OpenAI tokens" value={formatCompact(agent.totalTokens)} hint={`${formatCompact(agent.promptTokens)} in · ${formatCompact(agent.completionTokens)} out`} />
        <StatCard icon={Ticket} label="Tickets opened" value={formatNumber(tickets.total)} hint={`${formatNumber(tickets.unresolved)} still unresolved`} />
        <StatCard icon={TimerReset} label="Ticket resolution rate" value={formatPercent(tickets.resolutionRate)} hint={tickets.avgResolutionHours != null ? `avg ${tickets.avgResolutionHours} h to resolve` : "none resolved yet"} />
        <StatCard icon={MessagesSquare} label="Escalated conversations" value={formatNumber(conversations.escalated)} hint={`${formatPercent(conversations.escalationRate)} of conversations`} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <DailyBarChart title="Assistant replies per day" data={dailySeries(metrics, (d) => d.runs)} unit="replies" header={["Day", "Replies"]} />
        <DailyLineChart
          title="Average response time"
          description="Days without replies are left out."
          data={dailySeries(metrics, (d) => d.avgLatencyMs)}
          unit="average"
          format={(v) => formatDuration(v)}
          header={["Day", "Average"]}
        />
        <DailyBarChart title="OpenAI tokens per day" data={dailySeries(metrics, (d) => d.tokens)} unit="tokens" format={formatCompact} header={["Day", "Tokens"]} />
        <CategoryBarChart
          title="What customers asked about"
          description="Replies by detected intent."
          data={agent.intents.map((i) => ({ label: humanize(i.intent), value: i.count }))}
          unit="replies"
          header={["Intent", "Replies"]}
        />
        <CategoryBarChart title="Tickets by status" data={fromRecord(tickets.byStatus)} unit="tickets" header={["Status", "Tickets"]} />
        <CategoryBarChart title="Tickets by priority" data={fromRecord(tickets.byPriority)} unit="tickets" header={["Priority", "Tickets"]} />
      </div>
    </div>
  );
}
