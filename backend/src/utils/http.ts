import type { Request } from 'express';
import type { Actor } from '../types/actor.js';
import { UnauthorizedError } from './errors.js';

/** The authenticated actor. Throws 401 if a route forgot its auth middleware. */
export function getActor(req: Request): Actor {
  if (!req.actor) throw new UnauthorizedError();
  return req.actor;
}

export type Page<T> = { items: T[]; total: number };

/** Standard list envelope: `{ data, pagination }`. */
export function paginated<T>(page: Page<T>, query: { page: number; limit: number }) {
  return {
    data: page.items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total: page.total,
      totalPages: Math.max(1, Math.ceil(page.total / query.limit)),
    },
  };
}

export const offsetOf = (query: { page: number; limit: number }) => (query.page - 1) * query.limit;

/** Escapes LIKE wildcards so user search text is matched literally. */
export const escapeLike = (value: string) => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
