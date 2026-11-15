import type { Actor } from './actor.js';

declare global {
  namespace Express {
    interface Request {
      /** Set by the `authenticate` / `requireDelegatedUser` middleware. */
      actor?: Actor;
    }
  }
}

export {};
