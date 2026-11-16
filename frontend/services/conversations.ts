import { apiFetch } from "@/lib/api-client";
import type { Conversation, ConversationListItem, Message, Paginated } from "@/types/api";

export const conversationsService = {
  list: (query: { page?: number; limit?: number } = {}) =>
    apiFetch<Paginated<ConversationListItem>>("/api/conversations", { query }),
  messages: (id: string) =>
    apiFetch<{ data: { conversation: Conversation; messages: Message[] } }>(`/api/conversations/${id}/messages`).then(
      (r) => r.data,
    ),
};
