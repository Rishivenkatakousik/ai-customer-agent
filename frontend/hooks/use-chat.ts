"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { ApiError, errorMessage } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { chatService, type ChatStreamEvent } from "@/services/chat";
import { conversationsService } from "@/services/conversations";
import type { ApprovalRequest, Citation, Conversation, ConversationStatus, Message } from "@/types/api";

/** A message as the chat UI shows it: stored messages plus the turn being streamed. */
export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  sources: Citation[];
  /** An approval request the agent made (with `decision` once answered). */
  approval?: ApprovalRequest;
  /** Still being written. */
  streaming?: boolean;
  /** The assistant could not answer this turn. */
  failed?: boolean;
  /** Reply sent while the conversation is with human support. */
  paused?: boolean;
};

type Transcript = { conversation: Conversation; messages: Message[] };

const toChatMessage = (message: Message): ChatMessage => ({
  id: message.id,
  role: message.role === "user" ? "user" : "assistant",
  content: message.content,
  createdAt: message.createdAt,
  sources: message.metadata.sources ?? [],
  approval: message.metadata.interrupt,
  paused: message.metadata.paused,
});

const toStoredMessage = (message: ChatMessage, conversationId: string): Message => ({
  id: message.id,
  conversationId,
  role: message.role,
  content: message.content,
  createdAt: message.createdAt,
  metadata: {
    sources: message.sources,
    ...(message.approval ? { interrupt: message.approval } : {}),
    ...(message.paused ? { paused: true } : {}),
  },
});

const now = () => new Date().toISOString();
const tempId = () => `local-${crypto.randomUUID()}`;

/**
 * Everything the chat screen needs for one conversation.
 *
 * Stored messages come from the query cache. While a turn streams, its messages live
 * in local state; when the turn finishes they are written into the cache in the same
 * update that clears the local copy, so nothing flickers or appears twice.
 */
export function useChat(initialConversationId?: string) {
  const queryClient = useQueryClient();
  const [conversationId, setConversationId] = useState(initialConversationId);
  const [activity, setActivity] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // The turn in progress. Kept in a ref (the source of truth while streaming) and
  // mirrored into state for rendering.
  const liveRef = useRef<ChatMessage[]>([]);
  const [live, setLiveState] = useState<ChatMessage[]>([]);
  const statusRef = useRef<ConversationStatus | null>(null);
  const [liveStatus, setLiveStatusState] = useState<ConversationStatus | null>(null);

  const setLive = (next: ChatMessage[]) => {
    liveRef.current = next;
    setLiveState(next);
  };
  const updateLive = (id: string, change: (message: ChatMessage) => ChatMessage) =>
    setLive(liveRef.current.map((message) => (message.id === id ? change(message) : message)));
  const setLiveStatus = (next: ConversationStatus | null) => {
    statusRef.current = next;
    setLiveStatusState(next);
  };

  useEffect(() => () => abortRef.current?.abort(), []);

  const transcript = useQuery({
    queryKey: queryKeys.conversations.messages(conversationId ?? "new"),
    queryFn: () => conversationsService.messages(conversationId!),
    // Paused while streaming so a background refetch cannot race the turn being written.
    enabled: Boolean(conversationId) && !streaming,
  });

  const stored = transcript.data?.messages.filter((m) => m.role !== "system").map(toChatMessage) ?? [];
  const messages = [...stored, ...live];
  const status: ConversationStatus | null = liveStatus ?? transcript.data?.conversation.status ?? null;

  /** Reads a turn's events into the live messages. */
  async function consume(events: AsyncGenerator<ChatStreamEvent>, userMessage: ChatMessage | null) {
    let replyId = tempId();
    setLive([
      ...(userMessage ? [userMessage] : []),
      { id: replyId, role: "assistant", content: "", createdAt: now(), sources: [], streaming: true },
    ]);
    let userId = userMessage?.id;
    let currentId = conversationId;
    let outcome: "done" | "failed" | "cut" = "cut";

    for await (const { event, data } of events) {
      if (event === "conversation") {
        if (!currentId) {
          currentId = data.conversationId;
          setConversationId(data.conversationId);
          // Update the address bar without navigating, so this screen (and the stream) stays put.
          window.history.replaceState(null, "", `/chat/${data.conversationId}`);
        }
        if (userId && data.userMessageId) {
          const savedId = data.userMessageId;
          updateLive(userId, (m) => ({ ...m, id: savedId }));
          userId = savedId;
        }
        setLiveStatus(data.status);
      } else if (event === "status") {
        setActivity(data.message);
      } else if (event === "token") {
        setActivity(null);
        updateLive(replyId, (m) => ({ ...m, content: data.replace ? data.text : m.content + data.text }));
      } else if (event === "interrupt") {
        const { messageId, ...request } = data;
        updateLive(replyId, (m) => ({ ...m, id: messageId, approval: request }));
        replyId = messageId;
      } else if (event === "done") {
        outcome = "done";
        setLiveStatus(data.conversationStatus);
        const finalId = data.messageId ?? replyId;
        updateLive(replyId, (m) => ({
          ...m,
          id: finalId,
          content: data.message,
          sources: data.sources,
          streaming: false,
          paused: data.conversationStatus === "escalated" && !data.ticketId && !m.approval ? true : undefined,
        }));
        replyId = finalId;
        if (data.ticketId) toast.success(`Support ticket #${data.ticketId} created`);
      } else if (event === "error") {
        outcome = "failed";
        updateLive(replyId, (m) => ({ ...m, content: data.message, streaming: false, failed: true }));
      }
    }

    if (outcome === "cut") {
      updateLive(replyId, (m) => ({
        ...m,
        streaming: false,
        failed: true,
        content: m.content || "The connection was interrupted. Please try again.",
      }));
    }
    return { conversationId: currentId, ok: outcome === "done" };
  }

  /** Moves the finished turn into the cache and refreshes everything that depends on it. */
  function settle(finalId: string | undefined, ok: boolean) {
    setActivity(null);
    if (finalId) {
      const key = queryKeys.conversations.messages(finalId);
      const finished = liveRef.current;
      const status = statusRef.current;
      if (ok) {
        queryClient.setQueryData<Transcript>(key, (old) => ({
          conversation: {
            ...(old?.conversation ?? {
              id: finalId,
              userId: 0,
              title: finished[0]?.content.slice(0, 60) ?? "New conversation",
              createdAt: now(),
              updatedAt: now(),
            }),
            status: status ?? old?.conversation.status ?? "active",
          },
          messages: [...(old?.messages ?? []), ...finished.map((m) => toStoredMessage(m, finalId))],
        }));
        setLive([]);
      } else {
        // Keep the failure notice on screen; the server's copy (which has the customer's
        // message) replaces everything else.
        setLive(finished.filter((m) => m.failed));
        void queryClient.invalidateQueries({ queryKey: key });
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.conversations.all, refetchType: "active" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.orders.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.refunds.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.tickets.all });
    } else {
      setLive([]);
    }
    setLiveStatus(null);
    setStreaming(false);
  }

  async function run(start: (signal: AbortSignal) => AsyncGenerator<ChatStreamEvent>, userMessage: ChatMessage | null, onRefused?: () => void) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStreaming(true);
    setActivity("Sending…");
    try {
      const result = await consume(start(controller.signal), userMessage);
      settle(result.conversationId, result.ok);
    } catch (error) {
      if (controller.signal.aborted) return;
      setLive([]);
      setLiveStatus(null);
      setActivity(null);
      setStreaming(false);
      onRefused?.();
      if (error instanceof ApiError && error.code === "APPROVAL_PENDING") {
        toast.warning("Please approve or decline the pending request first.");
      } else {
        toast.error(errorMessage(error));
      }
    }
  }

  function send(text: string) {
    const message = text.trim();
    if (!message || streaming) return;
    const userMessage: ChatMessage = { id: tempId(), role: "user", content: message, createdAt: now(), sources: [] };
    void run((signal) => chatService.send(message, conversationId, signal), userMessage);
  }

  function answer(messageId: string, approved: boolean) {
    if (!conversationId || streaming) return;
    const key = queryKeys.conversations.messages(conversationId);
    queryClient.setQueryData<Transcript>(key, (old) =>
      old
        ? {
            ...old,
            messages: old.messages.map((m) =>
              m.id === messageId && m.metadata.interrupt
                ? { ...m, metadata: { ...m.metadata, interrupt: { ...m.metadata.interrupt, decision: approved ? "approved" : "declined" } } }
                : m,
            ),
          }
        : old,
    );
    void run(
      (signal) => chatService.answerApproval(conversationId, approved, signal),
      null,
      // Refused before it started: the server's state (request still pending) is the truth.
      () => void queryClient.invalidateQueries({ queryKey: key }),
    );
  }

  return {
    conversationId,
    conversation: transcript.data?.conversation,
    messages,
    status,
    activity,
    streaming,
    isLoading: Boolean(conversationId) && transcript.isPending && !streaming,
    loadError: transcript.error,
    retryLoad: transcript.refetch,
    send,
    answer,
  };
}
