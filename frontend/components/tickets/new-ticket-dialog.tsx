"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { NativeSelect } from "@/components/shared/native-select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { ticketsService } from "@/services/tickets";
import type { TicketPriority } from "@/types/api";

const PRIORITIES: { value: TicketPriority; label: string }[] = [
  { value: "low", label: "Low: a question, no rush" },
  { value: "medium", label: "Medium: needs attention" },
  { value: "high", label: "High: a problem with an order" },
  { value: "urgent", label: "Urgent: billing or safety issue" },
];

export function NewTicketDialog() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [issue, setIssue] = useState("");
  const [priority, setPriority] = useState<TicketPriority>("medium");

  const create = useMutation({
    mutationFn: () => ticketsService.create({ issue: issue.trim(), priority }),
    onSuccess: (ticket) => {
      toast.success(`Ticket #${ticket.id} created. Our team will reply within 1 business day.`);
      setOpen(false);
      setIssue("");
      setPriority("medium");
      void queryClient.invalidateQueries({ queryKey: queryKeys.tickets.all });
    },
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button />}>
        <Plus /> New ticket
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Open a support ticket</DialogTitle>
          <DialogDescription>Describe the problem, including any order numbers. A member of our team will follow up.</DialogDescription>
        </DialogHeader>
        <form
          id="ticket-form"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          {create.isError && (
            <Alert variant="destructive">
              <AlertDescription>{errorMessage(create.error)}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="issue">What do you need help with?</Label>
            <Textarea id="issue" rows={5} maxLength={2000} value={issue} onChange={(e) => setIssue(e.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="priority">Priority</Label>
            <NativeSelect id="priority" className="w-full" value={priority} onChange={setPriority} options={PRIORITIES} />
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="submit" form="ticket-form" disabled={create.isPending || issue.trim().length < 5}>
            {create.isPending ? "Creating…" : "Create ticket"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
