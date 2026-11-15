import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { env } from '../config/env.js';
import { UnauthorizedError } from '../utils/errors.js';
import { verifyDelegationToken } from '../utils/jwt.js';
import { bearerToken } from './auth.js';

const digest = (value: string) => createHash('sha256').update(value).digest();
const expectedServiceToken = digest(env.SERVICE_TOKEN);

/** Layer 1: proves the caller is our AI service (shared secret in X-Service-Token). */
export const requireService: RequestHandler = (req, _res, next) => {
  const provided = req.get('x-service-token');
  // Compare digests so the comparison is constant-time regardless of input length.
  if (!provided || !timingSafeEqual(digest(provided), expectedServiceToken)) {
    throw new UnauthorizedError('INVALID_SERVICE_TOKEN', 'Invalid service credentials');
  }
  next();
};

/**
 * Layer 2: says which customer the AI service is acting for. The identity comes
 * from a token the backend itself signed for this chat turn, never from a value
 * the model could choose, so a prompt-injected "look up user 7" cannot work.
 */
export const requireDelegatedUser: RequestHandler = (req, _res, next) => {
  const token = bearerToken(req);
  if (!token) throw new UnauthorizedError('DELEGATION_REQUIRED', 'A delegated user token is required');

  const { userId, conversationId } = verifyDelegationToken(token);
  req.actor = { userId, role: 'customer', via: 'agent', ...(conversationId ? { conversationId } : {}) };
  next();
};
