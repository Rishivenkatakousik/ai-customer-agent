import { z } from 'zod';

export const INT4_MAX = 2_147_483_647;

/** A positive integer id arriving as a string (path or query parameter). */
export const intIdParam = z.coerce
  .number({ error: 'must be a positive integer' })
  .int('must be a positive integer')
  .positive('must be a positive integer')
  .max(INT4_MAX, 'is out of range');

/** A positive integer id inside a JSON body. */
export const intId = z.number().int().positive().max(INT4_MAX);

export const idParams = z.object({ id: intIdParam });
export const uuidParams = z.object({ id: z.uuid('must be a valid id') });

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** "true" / "false" query flag. */
export const booleanFlag = z.enum(['true', 'false']).transform((value) => value === 'true');
