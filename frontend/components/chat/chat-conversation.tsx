"use client";

import { useParams } from "next/navigation";

import { ChatView } from "./chat-view";

/** Reads the conversation id from the URL; `key` gives each conversation fresh chat state. */
export function ChatConversation() {
  const { id } = useParams<{ id: string }>();
  return <ChatView key={id} conversationId={id} />;
}
