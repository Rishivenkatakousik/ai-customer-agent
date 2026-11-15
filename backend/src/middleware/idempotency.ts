import { and, eq, isNull, lt } from 'drizzle-orm';
import type { RequestHandler } from 'express';
import { db } from '../db/index.js';
import { idempotencyKeys } from '../db/schema.js';
import { BadRequestError, ConflictError } from '../utils/errors.js';
import { getActor } from '../utils/http.js';
import { logger } from '../utils/logger.js';

const KEY_PATTERN = /^[\w:.-]{8,200}$/;
/** A claim with no stored response after this long is from a request that died mid-flight. */
const STALE_CLAIM_MS = 60_000;

/**
 * Makes a mutating route safe to retry. The client sends an `Idempotency-Key`
 * header; the first request with a given key runs normally and its response is
 * stored, and any repeat of that key (same user, same route) gets the stored
 * response back instead of running the operation again.
 *
 * Use after an auth middleware. 5xx responses are not stored, so those can be retried.
 */
export const idempotent: RequestHandler = async (req, res, next) => {
  const actor = getActor(req);
  const key = req.get('idempotency-key');
  if (!key || !KEY_PATTERN.test(key)) {
    throw new BadRequestError(
      'IDEMPOTENCY_KEY_REQUIRED',
      'This operation requires an Idempotency-Key header (8-200 characters: letters, digits, _ : . -)',
    );
  }

  const route = `${req.method} ${req.baseUrl}${req.path}`;
  const scope = and(
    eq(idempotencyKeys.key, key),
    eq(idempotencyKeys.userId, actor.userId),
    eq(idempotencyKeys.route, route),
  );

  const claim = () =>
    db
      .insert(idempotencyKeys)
      .values({ key, userId: actor.userId, route })
      .onConflictDoNothing()
      .returning({ id: idempotencyKeys.id });

  let [claimed] = await claim();

  if (!claimed) {
    const [existing] = await db.select().from(idempotencyKeys).where(scope);

    if (existing && existing.responseStatus !== null) {
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(existing.responseStatus).json(existing.responseBody);
      return;
    }

    // Unfinished claim: take it over only if the original request is long dead.
    const staleBefore = new Date(Date.now() - STALE_CLAIM_MS);
    await db
      .delete(idempotencyKeys)
      .where(and(scope, isNull(idempotencyKeys.responseStatus), lt(idempotencyKeys.createdAt, staleBefore)));
    [claimed] = await claim();
    if (!claimed) {
      throw new ConflictError('IDEMPOTENCY_IN_PROGRESS', 'A request with this Idempotency-Key is still being processed');
    }
  }

  const claimId = claimed.id;
  const sendJson = res.json.bind(res);

  // Store the outcome before the response leaves, so a replay can never observe "in progress"
  // after the client has already seen the result.
  res.json = (body?: unknown) => {
    const status = res.statusCode;
    const persist =
      status >= 500
        ? db.delete(idempotencyKeys).where(eq(idempotencyKeys.id, claimId))
        : db
            .update(idempotencyKeys)
            .set({ responseStatus: status, responseBody: body ?? null })
            .where(eq(idempotencyKeys.id, claimId));

    Promise.resolve(persist)
      .catch((err: unknown) => logger.error({ err }, 'failed to store idempotent response'))
      .finally(() => sendJson(body));
    return res;
  };

  next();
};
