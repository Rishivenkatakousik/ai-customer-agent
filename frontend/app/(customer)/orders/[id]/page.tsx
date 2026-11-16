import type { Metadata } from "next";
import { Suspense } from "react";

import { ListSkeleton } from "@/components/shared/states";
import { OrderDetailPage } from "@/components/orders/order-detail-page";

export const metadata: Metadata = { title: "Order" };

export default function Page() {
  // The id in the URL is only known at request time, so this part streams in.
  return (
    <Suspense fallback={<ListSkeleton className="p-6" />}>
      <OrderDetailPage />
    </Suspense>
  );
}
