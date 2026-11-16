"use client";

import { AlertTriangle, FileText, Headset, LifeBuoy, Loader2 } from "lucide-react";
import { Fragment } from "react";

import type { ChatMessage } from "@/hooks/use-chat";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Citation } from "@/types/api";

/** Turns "[1]" in a reply into a small reference marker. */
function withCitationMarkers(text: string, cited: Set<number>) {
  return text.split(/(\[\d+\])/g).map((part, i) => {
    const match = /^\[(\d+)\]$/.exec(part);
    if (match && cited.has(Number(match[1]))) {
      return (
        <sup key={i} className="mx-0.5 rounded bg-primary/10 px-1 text-[0.7em] font-semibold text-primary">
          {match[1]}
        </sup>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function Sources({ sources }: { sources: Citation[] }) {
  return (
    <div className="mt-2 space-y-1 border-t pt-2">
      <p className="text-xs font-medium text-muted-foreground">Sources</p>
      <ul className="space-y-0.5">
        {sources.map((source, i) => (
          <li key={`${source.documentId}-${source.chunkIndex ?? i}`} className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="font-semibold text-primary">{source.index ?? i + 1}</span>
            <FileText className="size-3" />
            <span className="truncate">{source.filename}</span>
            {source.page ? <span>· page {source.page}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MessageBubble({ message, activity }: { message: ChatMessage; activity?: string | null }) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] space-y-1 sm:max-w-[75%]">
          <div className="rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm whitespace-pre-wrap text-primary-foreground">
            {message.content}
          </div>
          <p className="text-right text-[11px] text-muted-foreground">{formatTime(message.createdAt)}</p>
        </div>
      </div>
    );
  }

  const cited = new Set(message.sources.map((s, i) => s.index ?? i + 1));
  const Icon = message.paused ? Headset : LifeBuoy;
  const waiting = message.streaming && !message.content;

  return (
    <div className="flex gap-2.5">
      <div
        className={cn(
          "mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full",
          message.failed ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground",
        )}
      >
        {message.failed ? <AlertTriangle className="size-3.5" /> : <Icon className="size-3.5" />}
      </div>
      <div className="max-w-[85%] min-w-0 space-y-1 sm:max-w-[75%]">
        {waiting ? (
          <div className="flex items-center gap-2 rounded-2xl rounded-tl-md bg-muted px-3.5 py-2.5 text-sm text-muted-foreground" aria-live="polite">
            <Loader2 className="size-3.5 animate-spin" />
            {activity ?? "Thinking…"}
          </div>
        ) : (
          <div
            className={cn(
              "rounded-2xl rounded-tl-md px-3.5 py-2 text-sm whitespace-pre-wrap",
              message.failed ? "border border-destructive/30 bg-destructive/5" : "bg-muted",
            )}
          >
            {withCitationMarkers(message.content, cited)}
            {message.streaming && <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-foreground/40 align-text-bottom" />}
            {message.sources.length > 0 && !message.streaming && <Sources sources={message.sources} />}
          </div>
        )}
        {!message.streaming && <p className="text-[11px] text-muted-foreground">{formatTime(message.createdAt)}</p>}
      </div>
    </div>
  );
}
