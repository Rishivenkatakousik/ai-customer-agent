import { apiFetch } from "@/lib/api-client";
import type { KnowledgeDocument } from "@/types/api";

export const ACCEPTED_DOCUMENTS = ".pdf,.docx,.txt";

export const knowledgeService = {
  list: () => apiFetch<{ data: KnowledgeDocument[] }>("/api/knowledge/documents").then((r) => r.data),
  upload: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return apiFetch<{ data: KnowledgeDocument }>("/api/knowledge/upload", { method: "POST", body: form }).then(
      (r) => r.data,
    );
  },
  reprocess: (id: string) =>
    apiFetch<{ data: KnowledgeDocument }>(`/api/knowledge/documents/${id}/reprocess`, { method: "POST" }).then(
      (r) => r.data,
    ),
  remove: (id: string) => apiFetch<void>(`/api/knowledge/documents/${id}`, { method: "DELETE" }),
};
