import type { Metadata } from "next";

import { ChatView } from "@/components/chat/chat-view";

export const metadata: Metadata = { title: "Support chat" };

export default function NewChatPage() {
  return <ChatView />;
}
