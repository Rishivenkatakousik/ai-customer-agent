"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, Bot, Check, Clock, Coins, FileText, Headset, User, Wrench, X } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/shared/page-header";
import { ErrorState, ListSkeleton } from "@/components/shared/states";
import { ConversationStatusBadge, PriorityBadge, TicketStatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateTime, formatDuration, formatNumber, humanize } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { adminService } from "@/services/admin";
import type { Message } from "@/types/api";

import { TicketControls } from "./ticket-controls";

/** How the assistant produced a reply: shown only to admins. */
function AgentDetails({ message }: { message: Message }) {
  const m = message.metadata;
  const tokens = m.usage ? m.usage.promptTokens + m.usage.completionTokens : null;
  if (m.paused) {
    return (
      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <Headset className="size-3" /> Fixed note: conversation was with human support
      </p>
    );
  }
  if (!m.intent && !m.toolsUsed?.length && !m.error) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
      {m.intent && (
        <Badge variant="secondary" className="font-mono text-[10px]">
          {m.intent}
          {m.confidence != null && ` · ${Math.round(m.confidence * 100)}%`}
        </Badge>
      )}
      {m.toolsUsed && m.toolsUsed.length > 0 && (
        <span className="flex items-center gap-1">
          <Wrench className="size-3" /> {m.toolsUsed.join(" → ")}
        </span>
      )}
      {m.latencyMs != null && (
        <span className="flex items-center gap-1">
          <Clock className="size-3" /> {formatDuration(m.latencyMs)}
        </span>
      )}
      {tokens != null && (
        <span className="flex items-center gap-1">
          <Coins className="size-3" /> {formatNumber(tokens)} tokens
        </span>
      )}
      {m.error && (
        <span className="flex items-center gap-1 text-destructive">
          <AlertTriangle className="size-3" /> {m.error}
        </span>
      )}
    </div>
  );
}

function TranscriptMessage({ message }: { message: Message }) {
  const isUser = message.role === "user";
  const request = message.metadata.interrupt;
  return (
    <li className="flex gap-3">
      <div className={cn("mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full", isUser ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
        {isUser ? <User className="size-3.5" /> : <Bot className="size-3.5" />}
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{isUser ? "Customer" : "Assistant"}</span> · {formatDateTime(message.createdAt)}
        </p>
        <div className={cn("rounded-lg p-3 text-sm whitespace-pre-wrap", isUser ? "bg-primary/5" : "bg-muted/60", message.metadata.error && "ring-1 ring-destructive/40")}>
          {message.content}
        </div>
        {request && (
          <p className="flex items-center gap-1.5 text-xs font-medium">
            Approval request ({humanize(request.type)}):{" "}
            {request.decision === "approved" ? (
              <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
                <Check className="size-3" /> approved
              </span>
            ) : request.decision === "declined" ? (
              <span className="flex items-center gap-1 text-muted-foreground">
                <X className="size-3" /> declined
              </span>
            ) : (
              <span className="text-amber-700 dark:text-amber-300">waiting for the customer</span>
            )}
          </p>
        )}
        {message.metadata.sources && message.metadata.sources.length > 0 && (
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <FileText className="size-3" />
            {message.metadata.sources.map((s, i) => (
              <span key={i}>
                [{s.index ?? i + 1}] {s.filename}
                {s.page ? ` p.${s.page}` : ""}
              </span>
            ))}
          </p>
        )}
        {!isUser && <AgentDetails message={message} />}
      </div>
    </li>
  );
}

export function AdminConversationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const conversation = useQuery({ queryKey: queryKeys.admin.conversation(id), queryFn: () => adminService.conversation(id) });

  const back = (
    <Link href="/admin/conversations" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-ml-2")}>
      <ArrowLeft /> Conversations
    </Link>
  );
  if (conversation.isPending) return <PageContainer>{back}<ListSkeleton rows={5} /></PageContainer>;
  if (conversation.isError) return <PageContainer>{back}<ErrorState error={conversation.error} onRetry={() => void conversation.refetch()} /></PageContainer>;

  const data = conversation.data;
  const replies = data.messages.filter((m) => m.role === "assistant" && m.metadata.usage);
  const totalTokens = replies.reduce((sum, m) => sum + m.metadata.usage!.promptTokens + m.metadata.usage!.completionTokens, 0);

  return (
    <PageContainer className="max-w-7xl">
      {back}
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {data.title} <ConversationStatusBadge status={data.status} />
          </span>
        }
        description={`Started ${formatDateTime(data.createdAt)} · ${data.messages.length} messages · ${formatNumber(totalTokens)} tokens`}
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Transcript</CardTitle>
          </CardHeader>
          <CardContent>
            {data.messages.length === 0 ? (
              <p className="text-sm text-muted-foreground">No messages.</p>
            ) : (
              <ol className="space-y-5">
                {data.messages.map((message) => (
                  <TranscriptMessage key={message.id} message={message} />
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Customer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              <Link href={`/admin/customers/${data.customer.id}`} className="font-medium hover:underline">
                {data.customer.name}
              </Link>
              <p className="text-muted-foreground">{data.customer.email}</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Tickets</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {data.tickets.length === 0 && <p className="text-sm text-muted-foreground">No tickets for this conversation.</p>}
              {data.tickets.map((ticket) => (
                <div key={ticket.id} className="space-y-2 rounded-lg border p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">#{ticket.id}</span>
                    <TicketStatusBadge status={ticket.status} />
                    <PriorityBadge priority={ticket.priority} />
                  </div>
                  <p className="text-sm text-muted-foreground">{ticket.issue}</p>
                  <TicketControls ticket={ticket} />
                </div>
              ))}
              {data.status === "escalated" && (
                <p className="text-xs text-muted-foreground">Resolving the ticket hands the conversation back to the assistant.</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </PageContainer>
  );
}
