import { formatMoney } from "@/lib/format";
import type { OrderItem } from "@/types/api";

/** "StudioCast USB Microphone" or "AeroBuds Lite and 2 more" */
export function itemsSummary(items: OrderItem[]) {
  if (items.length === 0) return "No items";
  const [first, ...rest] = items;
  return rest.length ? `${first!.name} and ${rest.length} more` : first!.name;
}

export function OrderItemsTable({ items, total }: { items: OrderItem[]; total: number }) {
  return (
    <div className="divide-y rounded-lg border">
      {items.map((item) => (
        <div key={item.productId} className="flex items-center justify-between gap-4 p-3 text-sm">
          <div className="min-w-0">
            <p className="truncate font-medium">{item.name}</p>
            <p className="text-muted-foreground">
              {item.quantity} × {formatMoney(item.unitPrice)}
            </p>
          </div>
          <p className="shrink-0 tabular-nums">{formatMoney(item.quantity * item.unitPrice)}</p>
        </div>
      ))}
      <div className="flex items-center justify-between p-3 text-sm font-semibold">
        <span>Total</span>
        <span className="tabular-nums">{formatMoney(total)}</span>
      </div>
    </div>
  );
}
