"use client";

import { useQuery } from "@tanstack/react-query";
import { MessageSquarePlus } from "lucide-react";
import Link from "next/link";

import { ConversationStatusBadge } from "@/components/shared/status-badge";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelative } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { conversationsService } from "@/services/conversations";

export function ConversationList({ activeId, onNavigate }: { activeId?: string; onNavigate?: () => void }) {
  const query = { limit: 50 };
  const { data, isPending, isError } = useQuery({
    queryKey: queryKeys.conversations.list(query),
    queryFn: () => conversationsService.list(query),
  });

  return (
    <div className="flex h-full flex-col gap-3">
      <Link href="/chat" onClick={onNavigate} className={cn(buttonVariants({ variant: "outline" }), "w-full justify-start")}>
        <MessageSquarePlus /> New conversation
      </Link>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
        {isPending && Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-14 w-full rounded-lg" />)}
        {isError && <p className="px-2 text-sm text-muted-foreground">Could not load your conversations.</p>}
        {data?.data.length === 0 && <p className="px-2 text-sm text-muted-foreground">No conversations yet.</p>}
        {data?.data.map((conversation) => (
          <Link
            key={conversation.id}
            href={`/chat/${conversation.id}`}
            onClick={onNavigate}
            aria-current={conversation.id === activeId ? "page" : undefined}
            className={cn(
              "block space-y-1 rounded-lg px-2.5 py-2 transition-colors",
              conversation.id === activeId ? "bg-muted" : "hover:bg-muted/60",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-sm font-medium">{conversation.title}</p>
              <span className="shrink-0 text-[11px] text-muted-foreground">{formatRelative(conversation.updatedAt)}</span>
            </div>
            <p className="truncate text-xs text-muted-foreground">{conversation.lastMessage ?? "No messages yet"}</p>
            {conversation.status !== "active" && <ConversationStatusBadge status={conversation.status} />}
          </Link>
        ))}
      </div>
    </div>
  );
}
