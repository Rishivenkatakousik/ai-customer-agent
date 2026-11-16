"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, FileText, Loader2, RotateCw, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, ListSkeleton } from "@/components/shared/states";
import { DocumentStatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { errorMessage } from "@/lib/api-client";
import { formatBytes, formatRelative } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { ACCEPTED_DOCUMENTS, knowledgeService } from "@/services/knowledge";
import type { KnowledgeDocument } from "@/types/api";

const inProgress = (d: KnowledgeDocument) => d.processingStatus === "pending" || d.processingStatus === "processing";

function UploadArea() {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const upload = useMutation({
    mutationFn: knowledgeService.upload,
    onSuccess: (doc) => {
      if (doc.processingStatus === "failed") toast.error(`${doc.filename} was saved but not processed: ${doc.error}`);
      else toast.success(`${doc.filename} uploaded. It will be searchable in a moment.`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.knowledge });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const send = (files: FileList | null) => {
    for (const file of Array.from(files ?? [])) upload.mutate(file);
    if (input.current) input.current.value = "";
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        send(e.dataTransfer.files);
      }}
      className={cn(
        "flex flex-col items-center gap-3 rounded-xl border-2 border-dashed p-8 text-center transition-colors",
        dragging ? "border-primary bg-primary/5" : "border-border",
      )}
    >
      <div className="flex size-10 items-center justify-center rounded-full bg-muted">
        {upload.isPending ? <Loader2 className="size-5 animate-spin" /> : <Upload className="size-5 text-muted-foreground" />}
      </div>
      <div className="space-y-1">
        <p className="font-medium">Drop policy documents here</p>
        <p className="text-sm text-muted-foreground">PDF, DOCX or TXT, up to 10 MB each. The assistant can cite them once processed.</p>
      </div>
      <input ref={input} type="file" accept={ACCEPTED_DOCUMENTS} multiple className="sr-only" id="document-upload" onChange={(e) => send(e.target.files)} />
      <Button variant="outline" onClick={() => input.current?.click()} disabled={upload.isPending}>
        Choose files
      </Button>
    </div>
  );
}

function DeleteDialog({ document, onClose }: { document: KnowledgeDocument | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (id: string) => knowledgeService.remove(id),
    onSuccess: () => {
      toast.success(`${document?.filename} deleted`);
      onClose();
      void queryClient.invalidateQueries({ queryKey: queryKeys.knowledge });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  return (
    <Dialog open={document !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {document?.filename}?</DialogTitle>
          <DialogDescription>The assistant will no longer be able to answer from it. This can&apos;t be undone.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={remove.isPending} onClick={() => document && remove.mutate(document.id)}>
            {remove.isPending ? "Deleting…" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AdminKnowledgePage() {
  const queryClient = useQueryClient();
  const [toDelete, setToDelete] = useState<KnowledgeDocument | null>(null);
  const documents = useQuery({
    queryKey: queryKeys.knowledge,
    queryFn: knowledgeService.list,
    // Poll while anything is still being processed.
    refetchInterval: (query) => (query.state.data?.some(inProgress) ? 2000 : false),
  });
  const reprocess = useMutation({
    mutationFn: knowledgeService.reprocess,
    onSuccess: (doc) => {
      toast.success(`Reprocessing ${doc.filename}`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.knowledge });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const ready = documents.data?.filter((d) => d.processingStatus === "ready") ?? [];

  return (
    <PageContainer>
      <PageHeader
        title="Knowledge base"
        description={
          documents.data
            ? `${ready.length} of ${documents.data.length} documents searchable · ${ready.reduce((s, d) => s + d.chunkCount, 0)} passages`
            : "Company documents the assistant answers policy questions from."
        }
      />
      <UploadArea />
      {documents.isPending ? (
        <ListSkeleton rows={3} />
      ) : documents.isError ? (
        <ErrorState error={documents.error} onRetry={() => void documents.refetch()} />
      ) : documents.data.length === 0 ? (
        <EmptyState icon={BookOpen} title="No documents yet" description="Upload your refund, shipping and other policies so the assistant can answer from them." />
      ) : (
        <div className="rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Document</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Passages</TableHead>
                <TableHead className="text-right">Uploaded</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {documents.data.map((doc) => (
                <TableRow key={doc.id} className="align-top">
                  <TableCell className="max-w-sm whitespace-normal">
                    <p className="flex items-center gap-2 font-medium">
                      <FileText className="size-4 shrink-0 text-muted-foreground" /> <span className="truncate">{doc.filename}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">{doc.documentType.toUpperCase()} · {formatBytes(doc.sizeBytes)}</p>
                    {doc.error && <p className="mt-1 text-xs text-destructive">{doc.error}</p>}
                  </TableCell>
                  <TableCell>
                    <span className="flex items-center gap-1.5">
                      <DocumentStatusBadge status={doc.processingStatus} />
                      {inProgress(doc) && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{doc.processingStatus === "ready" ? doc.chunkCount : "—"}</TableCell>
                  <TableCell className="text-right text-sm text-muted-foreground">{formatRelative(doc.createdAt)}</TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      {doc.processingStatus === "failed" && (
                        <Button variant="ghost" size="icon-sm" aria-label={`Reprocess ${doc.filename}`} disabled={reprocess.isPending} onClick={() => reprocess.mutate(doc.id)}>
                          <RotateCw />
                        </Button>
                      )}
                      <Button variant="ghost" size="icon-sm" aria-label={`Delete ${doc.filename}`} onClick={() => setToDelete(doc)}>
                        <Trash2 />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <DeleteDialog document={toDelete} onClose={() => setToDelete(null)} />
    </PageContainer>
  );
}
