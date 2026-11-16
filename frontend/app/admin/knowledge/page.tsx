import type { Metadata } from "next";

import { AdminKnowledgePage } from "@/components/admin/knowledge-page";

export const metadata: Metadata = { title: "Knowledge base" };

export default function Page() {
  return <AdminKnowledgePage />;
}
