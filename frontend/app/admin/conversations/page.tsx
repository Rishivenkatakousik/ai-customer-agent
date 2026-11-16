import type { Metadata } from "next";

import { AdminConversationsPage } from "@/components/admin/conversations-page";

export const metadata: Metadata = { title: "Conversations" };

export default function Page() {
  return <AdminConversationsPage />;
}
