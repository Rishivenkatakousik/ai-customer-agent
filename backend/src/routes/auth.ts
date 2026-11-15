import { Router, type Response } from 'express';
import { env } from '../config/env.js';
import { AUTH_COOKIE, authenticate } from '../middleware/auth.js';
import { authLimiter } from '../middleware/rateLimit.js';
import * as authService from '../services/auth.service.js';
import { getActor } from '../utils/http.js';
import { signAccessToken } from '../utils/jwt.js';
import { parse } from '../utils/validate.js';
import { loginBody, registerBody } from '../validators/auth.js';

export const authRouter = Router();

const cookieOptions = { httpOnly: true, secure: env.isProduction, sameSite: 'lax', path: '/' } as const;

function startSession(res: Response, user: authService.PublicUser) {
  const { token, expiresAt } = signAccessToken(user);
  res.cookie(AUTH_COOKIE, token, { ...cookieOptions, expires: expiresAt });
}

authRouter.post('/register', authLimiter, async (req, res) => {
  const user = await authService.register(parse(registerBody, req.body));
  startSession(res, user);
  res.status(201).json({ data: user });
});

authRouter.post('/login', authLimiter, async (req, res) => {
  const user = await authService.login(parse(loginBody, req.body));
  startSession(res, user);
  res.json({ data: user });
});

authRouter.post('/logout', (_req, res) => {
  res.clearCookie(AUTH_COOKIE, cookieOptions);
  res.status(204).end();
});

authRouter.get('/me', authenticate, async (req, res) => {
  res.json({ data: await authService.getUser(getActor(req).userId) });
});
