import type { RequestHandler } from 'express';
import type { Role } from '../types/actor.js';
import { ForbiddenError } from '../utils/errors.js';
import { getActor } from '../utils/http.js';

/** Use after `authenticate`. Agent (delegated) actors never pass an admin check. */
export const requireRole =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    const actor = getActor(req);
    if (actor.via !== 'user' || !roles.includes(actor.role)) throw new ForbiddenError();
    next();
  };

export const requireAdmin = requireRole('admin');
