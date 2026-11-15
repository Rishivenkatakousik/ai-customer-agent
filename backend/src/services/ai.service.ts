import { env } from '../config/env.js';
import { currentRequestId } from '../utils/requestContext.js';

/** The Python AI service could not be reached or refused the request. */
export class AiServiceError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AiServiceError';
    this.status = status;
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
