import { MapPin, Truck } from "lucide-react";

import { ShipmentStatusBadge } from "@/components/shared/status-badge";
import { formatDate, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Tracking } from "@/types/api";

export function TrackingTimeline({ tracking }: { tracking: Tracking }) {
  const shipment = tracking.shipment;
  const events = [...(shipment?.events ?? [])].reverse(); // newest first

  return (
    <div className="space-y-4">
      <p className="text-sm">{tracking.summary}</p>
      {shipment && (
        <dl className="grid gap-3 rounded-lg bg-muted/50 p-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-muted-foreground">Carrier</dt>
            <dd className="flex items-center gap-1.5 font-medium">
              <Truck className="size-3.5" /> {shipment.carrier}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Tracking number</dt>
            <dd className="font-mono text-xs leading-5">{shipment.trackingNumber}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{shipment.deliveredAt ? "Delivered" : "Expected"}</dt>
            <dd className="font-medium">
              {shipment.deliveredAt
                ? formatDate(shipment.deliveredAt)
                : shipment.estimatedDelivery
                  ? formatDate(shipment.estimatedDelivery)
                  : "—"}
            </dd>
          </div>
        </dl>
      )}
      {events.length > 0 && (
        <ol className="space-y-0">
          {events.map((event, i) => (
            <li key={`${event.timestamp}-${i}`} className="relative flex gap-3 pb-4 last:pb-0">
              {i < events.length - 1 && <span aria-hidden className="absolute top-3 left-[5px] h-full w-px bg-border" />}
              <span
                aria-hidden
                className={cn("relative mt-1.5 size-[11px] shrink-0 rounded-full border-2", i === 0 ? "border-primary bg-primary" : "border-border bg-background")}
              />
              <div className="min-w-0 space-y-0.5 text-sm">
                <p className={cn(i === 0 && "font-medium")}>{event.description}</p>
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  {formatDateTime(event.timestamp)}
                  {event.location && (
                    <span className="flex items-center gap-1">
                      <MapPin className="size-3" /> {event.location}
                    </span>
                  )}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
      {shipment && <ShipmentStatusBadge status={shipment.status} />}
    </div>
  );
}
