import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { pinoHttp } from 'pino-http';
import { logger } from '../utils/logger.js';
import { runWithRequestContext } from '../utils/requestContext.js';

const VALID_REQUEST_ID = /^[\w-]{8,64}$/;

/**
 * Assigns each request an id (reusing a well-formed incoming X-Request-ID so one
 * id follows a request across frontend -> backend -> AI service -> backend),
 * echoes it on the response, and logs the request when it finishes.
 */
export const requestLogger = pinoHttp({
  logger,
  genReqId: (req, res) => {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && VALID_REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-ID', id);
    return id;
  },
  autoLogging: { ignore: (req) => req.url === '/health' },
  // One compact line per request; headers and bodies are never logged.
  serializers: {
    req: (req: { id: unknown; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
    res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
  },
  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
});

/** Makes the request id available to code that has no access to `req` (see utils/requestContext). */
export const requestContext: RequestHandler = (req, _res, next) => {
  runWithRequestContext({ requestId: String(req.id) }, next);
};
