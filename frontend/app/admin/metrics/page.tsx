import type { Metadata } from "next";

import { AdminMetricsPage } from "@/components/admin/metrics-page";

export const metadata: Metadata = { title: "Agent performance" };

export default function Page() {
  return <AdminMetricsPage />;
}
