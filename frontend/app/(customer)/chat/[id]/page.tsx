import type { Metadata } from "next";
import { Suspense } from "react";

import { ListSkeleton } from "@/components/shared/states";
import { ChatConversation } from "@/components/chat/chat-conversation";

export const metadata: Metadata = { title: "Support chat" };

export default function Page() {
  // The id in the URL is only known at request time, so this part streams in.
  return (
    <Suspense fallback={<ListSkeleton className="p-6" />}>
      <ChatConversation />
    </Suspense>
  );
}
