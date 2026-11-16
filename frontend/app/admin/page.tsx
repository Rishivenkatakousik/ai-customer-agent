import type { Metadata } from "next";

import { AdminOverviewPage } from "@/components/admin/overview-page";

export const metadata: Metadata = { title: "Overview" };

export default function Page() {
  return <AdminOverviewPage />;
}
