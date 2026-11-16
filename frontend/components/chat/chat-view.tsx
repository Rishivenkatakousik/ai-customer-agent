"use client";

import { Headset, History, LifeBuoy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ErrorState } from "@/components/shared/states";
import { ConversationStatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useChat } from "@/hooks/use-chat";

import { ApprovalCard } from "./approval-card";
import { ChatComposer } from "./chat-composer";
import { ConversationList } from "./conversation-list";
import { MessageBubble } from "./message-bubble";

const SUGGESTIONS = [
  "Where is my order?",
  "What is your refund policy?",
  "I'd like to cancel an order",
  "Has my refund been processed?",
  "How long does shipping take?",
];

function Welcome({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="mx-auto flex max-w-lg flex-1 flex-col items-center justify-center gap-5 py-10 text-center">
      <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
        <LifeBuoy className="size-6" />
      </div>
      <div className="space-y-1">
        <h2 className="text-lg font-semibold">How can we help?</h2>
        <p className="text-sm text-muted-foreground">
          Ask about your orders, deliveries, refunds or our policies. I can also cancel orders that haven&apos;t shipped (I&apos;ll always
          ask first) or connect you with our team.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {SUGGESTIONS.map((text) => (
          <Button key={text} variant="outline" size="sm" onClick={() => onPick(text)}>
            {text}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function ChatView({ conversationId: initialId }: { conversationId?: string }) {
  const chat = useChat(initialId);
  const [historyOpen, setHistoryOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrolledOnce = useRef(false);

  const lastMessage = chat.messages.at(-1);
  // Keep the newest content in view: jump there when a conversation opens, follow smoothly after that.
  useEffect(() => {
    if (chat.messages.length === 0) return;
    const smooth = scrolledOnce.current && !chat.streaming;
    bottomRef.current?.scrollIntoView({ block: "end", behavior: smooth ? "smooth" : "auto" });
    scrolledOnce.current = true;
  }, [chat.messages.length, lastMessage?.content, chat.activity, chat.streaming]);

  const awaitingApproval = chat.status === "awaiting_approval";
  const escalated = chat.status === "escalated";
  // The request that can still be answered: the most recent one without a decision.
  const pendingRequestId = awaitingApproval
    ? [...chat.messages].reverse().find((m) => m.approval && !m.approval.decision)?.id
    : undefined;

  return (
    <div className="flex h-[calc(100svh-3.5rem)] min-h-0 shrink-0 md:h-svh">
      <aside className="hidden w-72 shrink-0 border-r p-3 lg:block">
        <ConversationList activeId={chat.conversationId} />
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
          <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
            <SheetTrigger render={<Button variant="ghost" size="icon" className="lg:hidden" aria-label="Conversation history" />}>
              <History />
            </SheetTrigger>
            <SheetContent side="left" className="w-80 p-3">
              <SheetHeader className="p-0">
                <SheetTitle>Conversations</SheetTitle>
              </SheetHeader>
              <ConversationList activeId={chat.conversationId} onNavigate={() => setHistoryOpen(false)} />
            </SheetContent>
          </Sheet>
          <h1 className="min-w-0 flex-1 truncate font-medium">{chat.conversation?.title ?? "Support chat"}</h1>
          {chat.status && chat.status !== "active" && <ConversationStatusBadge status={chat.status} />}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-4 px-4 py-6">
            {chat.isLoading ? (
              <div className="space-y-4">
                <Skeleton className="ml-auto h-10 w-2/3 rounded-2xl" />
                <Skeleton className="h-20 w-3/4 rounded-2xl" />
              </div>
            ) : chat.loadError ? (
              <ErrorState error={chat.loadError} onRetry={() => void chat.retryLoad()} />
            ) : chat.messages.length === 0 ? (
              <Welcome onPick={chat.send} />
            ) : (
              chat.messages.map((message) =>
                message.approval ? (
                  <ApprovalCard
                    key={message.id}
                    request={message.approval}
                    actionable={message.id === pendingRequestId}
                    busy={chat.streaming}
                    onAnswer={(approved) => chat.answer(message.id, approved)}
                  />
                ) : (
                  <MessageBubble key={message.id} message={message} activity={message.streaming ? chat.activity : null} />
                ),
              )
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        <div className="shrink-0 border-t bg-background/95 p-3 sm:p-4">
          <div className="mx-auto w-full max-w-3xl space-y-2">
            {escalated && (
              <div className="flex items-start gap-2 rounded-lg bg-muted p-3 text-sm">
                <Headset className="mt-0.5 size-4 shrink-0" />
                <p>
                  This conversation is with our support team. They reply during business hours (Mon–Fri, 9am–6pm ET). You can keep adding
                  details here.
                </p>
              </div>
            )}
            <ChatComposer
              onSend={chat.send}
              busy={chat.streaming}
              disabled={awaitingApproval}
              hint={awaitingApproval ? "Please approve or decline the request above to continue." : undefined}
            />
          </div>
        </div>
      </section>
    </div>
  );
}
