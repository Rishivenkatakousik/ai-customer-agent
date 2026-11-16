"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { NativeSelect } from "@/components/shared/native-select";
import { errorMessage } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { ticketsService } from "@/services/tickets";
import type { Ticket, TicketPriority, TicketStatus } from "@/types/api";

const STATUSES: { value: TicketStatus; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "in_progress", label: "In progress" },
  { value: "resolved", label: "Resolved" },
  { value: "closed", label: "Closed" },
];
const PRIORITIES: { value: TicketPriority; label: string }[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "urgent", label: "Urgent" },
];

/** Inline status and priority editing. Resolving a ticket hands its escalated conversation back to the AI. */
export function TicketControls({ ticket }: { ticket: Pick<Ticket, "id" | "status" | "priority" | "conversationId"> }) {
  const queryClient = useQueryClient();
  const update = useMutation({
    mutationFn: (change: { status?: TicketStatus; priority?: TicketPriority }) => ticketsService.update(ticket.id, change),
    onSuccess: (updated, change) => {
      if (change.status && (change.status === "resolved" || change.status === "closed") && ticket.conversationId) {
        toast.success(`Ticket #${updated.id} ${change.status}. The conversation is back with the assistant.`);
      } else {
        toast.success(`Ticket #${updated.id} updated`);
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.tickets.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.admin.all });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  return (
    <div className="flex flex-wrap gap-2">
      <NativeSelect
        aria-label={`Status of ticket ${ticket.id}`}
        value={ticket.status}
        options={STATUSES}
        disabled={update.isPending}
        onChange={(status) => update.mutate({ status })}
      />
      <NativeSelect
        aria-label={`Priority of ticket ${ticket.id}`}
        value={ticket.priority}
        options={PRIORITIES}
        disabled={update.isPending}
        onChange={(priority) => update.mutate({ priority })}
      />
    </div>
  );
}
