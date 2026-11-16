import { toApiError } from "@/lib/api-client";
import type { ApprovalRequest, Citation, ConversationStatus } from "@/types/api";

/** Events streamed by POST /api/chat and POST /api/chat/:id/resume (see backend chat.service.ts). */
export type ChatStreamEvent =
  | { event: "conversation"; data: { conversationId: string; title: string; status: ConversationStatus; userMessageId?: string } }
  | { event: "status"; data: { message: string } }
  | { event: "token"; data: { text: string; replace?: boolean } }
  | { event: "interrupt"; data: ApprovalRequest & { messageId: string } }
  | {
      event: "done";
      data: {
        messageId: string | null;
        message: string;
        sources: Citation[];
        awaitingApproval: boolean;
        conversationStatus: ConversationStatus;
        ticketId: number | null;
      };
    }
  | { event: "error"; data: { code: string; message: string } };

function parseBlock(block: string): ChatStreamEvent | null {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  if (data.length === 0) return null;
  try {
    return { event, data: JSON.parse(data.join("\n")) } as ChatStreamEvent;
  } catch {
    return null;
  }
}

/**
 * POSTs to a chat endpoint and yields its server-sent events as they arrive.
 * (EventSource cannot POST, so the stream is read by hand.) Refusals that happen
 * before streaming starts, e.g. 409 APPROVAL_PENDING, are thrown as ApiError.
 */
export async function* streamChat(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<ChatStreamEvent> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body) throw await toApiError(response);

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value.replaceAll("\r\n", "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const parsed = parseBlock(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      if (parsed) yield parsed;
      boundary = buffer.indexOf("\n\n");
    }
  }
  const last = parseBlock(buffer);
  if (last) yield last;
}

export const chatService = {
  send: (message: string, conversationId: string | undefined, signal?: AbortSignal) =>
    streamChat("/api/chat", conversationId ? { conversationId, message } : { message }, signal),
  answerApproval: (conversationId: string, approved: boolean, signal?: AbortSignal) =>
    streamChat(`/api/chat/${conversationId}/resume`, { approved }, signal),
};
