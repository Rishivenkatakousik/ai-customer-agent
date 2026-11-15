import type { Request, RequestHandler } from 'express';
import { UnauthorizedError } from '../utils/errors.js';
import { verifyAccessToken } from '../utils/jwt.js';

export const AUTH_COOKIE = 'token';

export function bearerToken(req: Request): string | undefined {
  const header = req.get('authorization');
  if (!header) return undefined;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
}

/**
 * Requires a valid session. Browsers send the httpOnly cookie; scripts and
 * tests may send the same token as `Authorization: Bearer`.
 */
export const authenticate: RequestHandler = (req, _res, next) => {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const cookieToken = typeof cookies?.[AUTH_COOKIE] === 'string' ? (cookies[AUTH_COOKIE] as string) : undefined;
  const token = cookieToken ?? bearerToken(req);
  if (!token) throw new UnauthorizedError();

  const { userId, role } = verifyAccessToken(token);
  req.actor = { userId, role, via: 'user' };
  next();
};
