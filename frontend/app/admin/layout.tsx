import type { Metadata } from "next";

import { AppShell } from "@/components/layout/app-shell";

export const metadata: Metadata = {
  title: { default: "Admin", template: "%s · Brightcart Admin" },
};

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <AppShell area="admin">
      {children}
    </AppShell>
  );
}
