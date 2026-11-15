import type { ErrorRequestHandler, RequestHandler } from 'express';
import multer from 'multer';
import { env } from '../config/env.js';
import { AppError } from '../utils/errors.js';

type ErrorBody = { code: string; message: string; details?: unknown };

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}` },
    requestId: res.getHeader('X-Request-ID'),
  });
};

function toResponse(err: unknown): { status: number; body: ErrorBody } | undefined {
  if (err instanceof AppError) {
    return {
      status: err.status,
      body: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) },
    };
  }

  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return { status: 413, body: { code: 'FILE_TOO_LARGE', message: `File exceeds the ${env.MAX_UPLOAD_MB} MB limit` } };
    }
    return { status: 400, body: { code: 'INVALID_UPLOAD', message: err.message } };
  }

  // Errors raised by express.json()
  const type = (err as { type?: unknown } | null)?.type;
  if (type === 'entity.parse.failed') {
    return { status: 400, body: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' } };
  }
  if (type === 'entity.too.large') {
    return { status: 413, body: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' } };
  }

  return undefined;
}

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  const known = toResponse(err);
  const requestId = res.getHeader('X-Request-ID');

  if (known) {
    res.status(known.status).json({ error: known.body, requestId });
    return;
  }

  // Unknown failure: log everything, tell the client nothing about the internals.
  req.log.error({ err }, 'unhandled error');
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side. Please try again.' },
    requestId,
  });
};
