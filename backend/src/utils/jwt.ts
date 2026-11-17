import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import type { Role } from '../types/actor.js';
import { UnauthorizedError } from './errors.js';

const ALGORITHM = 'HS256' as const;
const ISSUER = 'support-backend';
const SESSION_AUDIENCE = 'support-app';
const AGENT_AUDIENCE = 'ai-service';

// ---- Session tokens (browser cookie / Bearer) ------------------------------

export function signAccessToken(user: { id: number; role: Role }): { token: string; expiresAt: Date } {
  const token = jwt.sign({ role: user.role }, env.JWT_SECRET, {
    algorithm: ALGORITHM,
    subject: String(user.id),
    issuer: ISSUER,
    audience: SESSION_AUDIENCE,
    expiresIn: env.JWT_EXPIRES_IN as NonNullable<jwt.SignOptions['expiresIn']>,
  });
  const { exp } = jwt.decode(token) as { exp: number };
  return { token, expiresAt: new Date(exp * 1000) };
}

export function verifyAccessToken(token: string): { userId: number; role: Role } {
  const claims = verifySession(token);
  const role = claims.role;
  if (role !== 'customer' && role !== 'admin') throw new UnauthorizedError('INVALID_TOKEN', 'Invalid token');
  return { userId: subjectToUserId(claims.sub), role };
}

/** Accepts the current secret and, during a rotation, the previous one. */
function verifySession(token: string): jwt.JwtPayload {
  try {
    return verify(token, env.JWT_SECRET, SESSION_AUDIENCE);
  } catch (err) {
    if (!env.JWT_SECRET_PREVIOUS) throw err;
    return verify(token, env.JWT_SECRET_PREVIOUS, SESSION_AUDIENCE);
  }
}

// ---- Delegation tokens (backend -> AI service -> backend internal API) ------

/**
 * A short-lived token that lets the AI service call the internal API as one
 * specific customer. Signed with a different secret and audience than session
 * tokens, so neither kind can be used in place of the other.
 */
export function signDelegationToken(input: { userId: number; conversationId?: string }): string {
  return jwt.sign(
    { scope: 'agent', ...(input.conversationId ? { conversationId: input.conversationId } : {}) },
    env.DELEGATION_JWT_SECRET,
    {
      algorithm: ALGORITHM,
      subject: String(input.userId),
      issuer: ISSUER,
      audience: AGENT_AUDIENCE,
      expiresIn: env.DELEGATION_JWT_TTL_SECONDS,
    },
  );
}

export function verifyDelegationToken(token: string): { userId: number; conversationId?: string } {
  const claims = verify(token, env.DELEGATION_JWT_SECRET, AGENT_AUDIENCE);
  if (claims.scope !== 'agent') throw new UnauthorizedError('INVALID_TOKEN', 'Invalid token');
  return {
    userId: subjectToUserId(claims.sub),
    ...(typeof claims.conversationId === 'string' ? { conversationId: claims.conversationId } : {}),
  };
}

// ---- Shared -----------------------------------------------------------------

function verify(token: string, secret: string, audience: string): jwt.JwtPayload {
  try {
    const claims = jwt.verify(token, secret, { algorithms: [ALGORITHM], issuer: ISSUER, audience });
    if (typeof claims === 'string') throw new Error('unexpected string payload');
    return claims;
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) throw new UnauthorizedError('TOKEN_EXPIRED', 'Token has expired');
    throw new UnauthorizedError('INVALID_TOKEN', 'Invalid token');
  }
}

function subjectToUserId(sub: unknown): number {
  const id = Number(sub);
  if (!Number.isInteger(id) || id <= 0) throw new UnauthorizedError('INVALID_TOKEN', 'Invalid token');
  return id;
}
