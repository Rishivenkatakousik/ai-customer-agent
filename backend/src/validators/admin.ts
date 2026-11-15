import { z } from 'zod';
import { conversationStatus } from '../db/schema.js';
import { intIdParam, paginationQuery } from './common.js';

export const adminConversationsQuery = paginationQuery.extend({
  status: z.enum(conversationStatus.enumValues).optional(),
  userId: intIdParam.optional(),
});

export const adminCustomersQuery = paginationQuery.extend({
  search: z.string().trim().min(1).max(100).optional(),
});

export const metricsQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});

export type AdminConversationsQuery = z.infer<typeof adminConversationsQuery>;
export type AdminCustomersQuery = z.infer<typeof adminCustomersQuery>;
export type MetricsQuery = z.infer<typeof metricsQuery>;
