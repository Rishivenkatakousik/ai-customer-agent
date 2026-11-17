import { expect, request, type APIRequestContext } from "@playwright/test";

export const DEMO = { email: "demo@example.com", password: "Demo1234!" };
export const ADMIN = { email: "admin@example.com", password: "Admin1234!" };

export type SseEvent = { event: string; data: Record<string, any> };

/** A logged-in API client (its own cookie jar). */
export async function signIn(baseURL: string, credentials: { email: string; password: string }): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL, ignoreHTTPSErrors: true });
  const response = await api.post("/api/auth/login", { data: credentials });
  expect(response.status(), `login as ${credentials.email}`).toBe(200);
  return api;
}

export function parseSse(body: string): SseEvent[] {
  return body
    .trim()
    .split("\n\n")
    .map((block) => {
      const lines = block.split("\n");
      const event = lines.find((l) => l.startsWith("event:"))?.slice(6).trim() ?? "message";
      const data = lines.find((l) => l.startsWith("data:"))?.slice(5).trim() ?? "{}";
      return { event, data: JSON.parse(data) };
    });
}

/** Sends a chat message and returns every event of the turn. */
export async function say(api: APIRequestContext, message: string, conversationId?: string): Promise<SseEvent[]> {
  const response = await api.post("/api/chat", { data: conversationId ? { conversationId, message } : { message } });
  expect(response.status(), `chat: ${message}`).toBe(200);
  expect(response.headers()["content-type"]).toContain("text/event-stream");
  return parseSse(await response.text());
}

export async function decide(api: APIRequestContext, conversationId: string, approved: boolean): Promise<SseEvent[]> {
  const response = await api.post(`/api/chat/${conversationId}/resume`, { data: { approved } });
  expect(response.status()).toBe(200);
  return parseSse(await response.text());
}

export const conversationOf = (events: SseEvent[]) => events[0]!.data.conversationId as string;
export const doneOf = (events: SseEvent[]) => events.at(-1)!;

/** The admin's view of a conversation: the transcript with how each reply was produced. */
export async function transcript(admin: APIRequestContext, conversationId: string) {
  const response = await admin.get(`/api/admin/conversations/${conversationId}`);
  expect(response.status()).toBe(200);
  return (await response.json()).data as { status: string; messages: { role: string; content: string; metadata: Record<string, any> }[] };
}
