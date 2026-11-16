import { humanize } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  ConversationStatus,
  DocumentStatus,
  OrderStatus,
  RefundStatus,
  ShipmentStatus,
  TicketPriority,
  TicketStatus,
} from "@/types/api";

type Tone = "neutral" | "info" | "progress" | "good" | "warning" | "critical";

const TONES: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground ring-border",
  info: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/50 dark:text-sky-200 dark:ring-sky-900",
  progress: "bg-violet-50 text-violet-800 ring-violet-200 dark:bg-violet-950/50 dark:text-violet-200 dark:ring-violet-900",
  good: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-900",
  warning: "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-900",
  critical: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/50 dark:text-red-200 dark:ring-red-900",
};

const DOT: Record<Tone, string> = {
  neutral: "bg-muted-foreground/60",
  info: "bg-sky-500",
  progress: "bg-violet-500",
  good: "bg-emerald-500",
  warning: "bg-amber-500",
  critical: "bg-red-500",
};

/** A coloured pill that always carries its text label, so meaning never rests on colour alone. */
export function StatusPill({ tone, label, className }: { tone: Tone; label: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset",
        TONES[tone],
        className,
      )}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", DOT[tone])} />
      {label}
    </span>
  );
}

const ORDER: Record<OrderStatus, Tone> = {
  pending: "neutral",
  processing: "info",
  shipped: "progress",
  delivered: "good",
  cancelled: "critical",
};
const SHIPMENT: Record<ShipmentStatus, Tone> = {
  label_created: "neutral",
  in_transit: "progress",
  out_for_delivery: "info",
  delivered: "good",
  exception: "warning",
  cancelled: "critical",
};
const REFUND: Record<RefundStatus, Tone> = { pending: "warning", approved: "info", rejected: "critical", processed: "good" };
const TICKET: Record<TicketStatus, Tone> = { open: "warning", in_progress: "info", resolved: "good", closed: "neutral" };
const PRIORITY: Record<TicketPriority, Tone> = { low: "neutral", medium: "info", high: "warning", urgent: "critical" };
const CONVERSATION: Record<ConversationStatus, Tone> = {
  active: "info",
  awaiting_approval: "warning",
  escalated: "critical",
  resolved: "good",
};
const DOCUMENT: Record<DocumentStatus, Tone> = { pending: "neutral", processing: "info", ready: "good", failed: "critical" };

export const OrderStatusBadge = ({ status }: { status: OrderStatus }) => <StatusPill tone={ORDER[status]} label={humanize(status)} />;
export const ShipmentStatusBadge = ({ status }: { status: ShipmentStatus }) => (
  <StatusPill tone={SHIPMENT[status]} label={humanize(status)} />
);
export const RefundStatusBadge = ({ status }: { status: RefundStatus }) => <StatusPill tone={REFUND[status]} label={humanize(status)} />;
export const TicketStatusBadge = ({ status }: { status: TicketStatus }) => <StatusPill tone={TICKET[status]} label={humanize(status)} />;
export const PriorityBadge = ({ priority }: { priority: TicketPriority }) => (
  <StatusPill tone={PRIORITY[priority]} label={humanize(priority)} />
);
export const ConversationStatusBadge = ({ status }: { status: ConversationStatus }) => (
  <StatusPill tone={CONVERSATION[status]} label={status === "awaiting_approval" ? "Awaiting approval" : humanize(status)} />
);
export const DocumentStatusBadge = ({ status }: { status: DocumentStatus }) => (
  <StatusPill tone={DOCUMENT[status]} label={humanize(status)} />
);
