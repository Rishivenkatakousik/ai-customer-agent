"use client";

import { Check, Loader2, PackageX, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ApprovalRequest } from "@/types/api";

/**
 * The agent's request for permission (e.g. to cancel an order). Nothing happens
 * until the customer presses Approve; Decline leaves everything as it is.
 */
export function ApprovalCard({
  request,
  actionable,
  busy,
  onAnswer,
}: {
  request: ApprovalRequest;
  /** Only the latest unanswered request can be answered. */
  actionable: boolean;
  busy: boolean;
  onAnswer: (approved: boolean) => void;
}) {
  const decided = request.decision;
  return (
    <div className="flex gap-2.5">
      <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200">
        <PackageX className="size-3.5" />
      </div>
      <div
        className={cn(
          "w-full max-w-md space-y-3 rounded-2xl rounded-tl-md border p-4",
          actionable && !decided ? "border-amber-300 bg-amber-50/60 dark:border-amber-900 dark:bg-amber-950/30" : "bg-card",
        )}
      >
        <div className="space-y-1">
          <p className="text-sm font-semibold">
            {request.type === "cancel_order" && request.order_id ? `Cancel order #${request.order_id}?` : "Confirm this action?"}
          </p>
          <p className="text-sm text-muted-foreground">{request.summary}</p>
        </div>

        {(request.items?.length || request.refund_amount != null) && (
          <dl className="space-y-1 rounded-lg bg-background/70 p-3 text-sm">
            {request.items?.length ? (
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Items</dt>
                <dd className="text-right">{request.items.join(", ")}</dd>
              </div>
            ) : null}
            {request.refund_amount != null && (
              <div className="flex justify-between gap-4">
                <dt className="text-muted-foreground">Refund</dt>
                <dd className="font-medium tabular-nums">{formatMoney(request.refund_amount)}</dd>
              </div>
            )}
          </dl>
        )}

        {decided ? (
          <p className={cn("flex items-center gap-1.5 text-sm font-medium", decided === "approved" ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground")}>
            {decided === "approved" ? <Check className="size-4" /> : <X className="size-4" />}
            {decided === "approved" ? "You approved this" : "You declined this. Nothing was changed."}
          </p>
        ) : actionable ? (
          <div className="flex gap-2">
            <Button onClick={() => onAnswer(true)} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <Check />} Yes, cancel it
            </Button>
            <Button variant="outline" onClick={() => onAnswer(false)} disabled={busy}>
              No, keep it
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">This request is no longer active.</p>
        )}
      </div>
    </div>
  );
}
