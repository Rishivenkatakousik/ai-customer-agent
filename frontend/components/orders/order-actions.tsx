"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage, newIdempotencyKey } from "@/lib/api-client";
import { formatMoney } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { ordersService, refundsService } from "@/services/orders";

function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  reasonLabel,
  required,
  pending,
  error,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel: string;
  reasonLabel: string;
  required?: boolean;
  pending: boolean;
  error: unknown;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const invalid = required && reason.trim().length < 3;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          id="reason-form"
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!invalid) onConfirm(reason.trim());
          }}
        >
          {Boolean(error) && (
            <Alert variant="destructive">
              <AlertDescription>{errorMessage(error)}</AlertDescription>
            </Alert>
          )}
          <Label htmlFor="reason">{reasonLabel}</Label>
          <Textarea id="reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Back
          </Button>
          <Button type="submit" form="reason-form" disabled={pending || invalid}>
            {pending ? "Please wait…" : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function useRefreshOrder(orderId: number) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.orders.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.refunds.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.orders.detail(orderId) }),
    ]);
}

export function CancelOrderButton({ orderId, refundAmount }: { orderId: number; refundAmount: number | null }) {
  const [open, setOpen] = useState(false);
  // One key per dialog opening: a double submit or retry cannot cancel twice.
  const [key, setKey] = useState(newIdempotencyKey);
  const refresh = useRefreshOrder(orderId);
  const cancel = useMutation({
    mutationFn: (reason: string) => ordersService.cancel(orderId, reason || "Cancelled at customer request", key),
    onSuccess: async ({ refund }) => {
      setOpen(false);
      toast.success(`Order #${orderId} cancelled. Your ${formatMoney(refund.amount)} refund has been approved.`);
      await refresh();
    },
  });

  return (
    <>
      <Button
        variant="destructive"
        onClick={() => {
          cancel.reset();
          setKey(newIdempotencyKey());
          setOpen(true);
        }}
      >
        Cancel order
      </Button>
      <ReasonDialog
        open={open}
        onOpenChange={setOpen}
        title={`Cancel order #${orderId}?`}
        description={
          <>
            The whole order will be cancelled
            {refundAmount != null && <> and {formatMoney(refundAmount)} refunded to your original payment method</>}. This can&apos;t be undone.
          </>
        }
        reasonLabel="Reason (optional)"
        confirmLabel="Cancel order"
        pending={cancel.isPending}
        error={cancel.error}
        onConfirm={(reason) => cancel.mutate(reason)}
      />
    </>
  );
}

export function RequestRefundButton({ orderId, total }: { orderId: number; total: number }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState(newIdempotencyKey);
  const refresh = useRefreshOrder(orderId);
  const request = useMutation({
    mutationFn: (reason: string) => refundsService.create({ orderId, reason }, key),
    onSuccess: async (refund) => {
      setOpen(false);
      toast.success(`Refund request #${refund.id} submitted. We'll review it within 2 business days.`);
      await refresh();
    },
  });

  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          request.reset();
          setKey(newIdempotencyKey());
          setOpen(true);
        }}
      >
        Request a refund
      </Button>
      <ReasonDialog
        open={open}
        onOpenChange={setOpen}
        title={`Request a refund for order #${orderId}`}
        description={<>You&apos;ll be refunded up to {formatMoney(total)} once our team approves the request.</>}
        reasonLabel="What went wrong?"
        required
        confirmLabel="Submit request"
        pending={request.isPending}
        error={request.error}
        onConfirm={(reason) => request.mutate(reason)}
      />
    </>
  );
}
