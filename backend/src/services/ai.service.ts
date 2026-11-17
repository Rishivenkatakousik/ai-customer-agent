import { env } from '../config/env.js';
import { currentRequestId } from '../utils/requestContext.js';

/** The Python AI service could not be reached or refused the request. */
export class AiServiceError extends Error {
  readonly status: number | undefined;
  /** The AI service's own error code, when it answered with one (e.g. NO_PENDING_APPROVAL). */
  readonly code: string | undefined;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Client for the Python AI service. All calls carry the shared service token and
 * the current request id, so one id follows a request through both services.
 */
async function post(path: string, body: unknown, timeoutMs: number): Promise<unknown> {
  const requestId = currentRequestId();
  let response: Response;
  try {
    response = await fetch(new URL(path, env.AI_SERVICE_URL), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-service-token': env.SERVICE_TOKEN,
        ...(requestId ? { 'x-request-id': requestId } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new AiServiceError(`AI service is unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!response.ok) throw new AiServiceError(`AI service responded with ${response.status}`, response.status);
  return response.json().catch(() => ({}));
}

/**
 * Asks the AI service to chunk and embed a document. Returns as soon as the job is
 * accepted; the AI service reports progress back through
 * PATCH /internal/v1/knowledge/documents/:id/status.
 */
export async function requestIngestion(documentId: string): Promise<void> {
  await post('/agent/ingest', { document_id: documentId }, 5_000);
}

export type KnowledgeSearchHit = {
  document_id: string;
  filename: string;
  page: number | null;
  chunk_index: number | null;
  score: number;
  content: string;
};

/** What the knowledge base returns for a query, with relevance scores. For admins checking coverage. */
export async function searchKnowledge(query: string, k?: number): Promise<{ min_score: number; results: KnowledgeSearchHit[] }> {
  const result = await post('/agent/knowledge/search', { query, ...(k ? { k } : {}) }, 20_000);
  return result as { min_score: number; results: KnowledgeSearchHit[] };
}

// ---- Agent turns (server-sent events) ---------------------------------------------------

export type AgentEvent = { event: string; data: Record<string, unknown> };

/** A turn may include several model calls and tool calls; give it room, but not forever. */
const AGENT_TURN_TIMEOUT_MS = 120_000;

function parseEvent(block: string): AgentEvent | undefined {
  let event = 'message';
  const dataLines: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (dataLines.length === 0) return undefined;
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) as Record<string, unknown> };
  } catch {
    return undefined;
  }
}

/**
 * Runs an agent turn in the AI service and yields its events as they arrive.
 *
 * `userToken` is the short-lived delegated token for the customer; the AI service
 * hands it back to us on every tool call, which is how those calls are tied to
 * this customer and no one else.
 *
 * Throws AiServiceError if the service cannot be reached or refuses the request.
 */
export async function* streamAgent(
  path: '/agent/chat' | '/agent/resume',
  body: Record<string, unknown>,
  userToken: string,
): AsyncGenerator<AgentEvent> {
  const requestId = currentRequestId();
  let response: Response;
  try {
    response = await fetch(new URL(path, env.AI_SERVICE_URL), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'x-service-token': env.SERVICE_TOKEN,
        authorization: `Bearer ${userToken}`,
        ...(requestId ? { 'x-request-id': requestId } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(AGENT_TURN_TIMEOUT_MS),
    });
  } catch (err) {
    throw new AiServiceError(`AI service is unreachable: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!response.ok || !response.body) {
    const problem = (await response.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
    throw new AiServiceError(
      problem.error?.message ?? `AI service responded with ${response.status}`,
      response.status,
      problem.error?.code,
    );
  }

  // Events are separated by a blank line; a network chunk can end anywhere, so buffer.
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true }).replaceAll('\r\n', '\n');
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const event = parseEvent(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + 2);
        if (event) yield event;
        boundary = buffer.indexOf('\n\n');
      }
    }
  } catch (err) {
    throw new AiServiceError(`AI service stream failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const last = parseEvent(buffer);
  if (last) yield last;
}
