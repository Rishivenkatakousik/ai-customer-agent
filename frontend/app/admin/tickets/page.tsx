import type { Metadata } from "next";

import { AdminTicketsPage } from "@/components/admin/tickets-page";

export const metadata: Metadata = { title: "Tickets" };

export default function Page() {
  return <AdminTicketsPage />;
}
