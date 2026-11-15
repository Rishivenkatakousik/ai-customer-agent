import { z } from 'zod';
import { orderStatus } from '../db/schema.js';
import { paginationQuery } from './common.js';

export const listOrdersQuery = paginationQuery.extend({
  status: z.enum(orderStatus.enumValues).optional(),
});

export const cancelOrderBody = z.object({
  reason: z.string().trim().min(1).max(500).default('Cancelled at customer request'),
});

export type ListOrdersQuery = z.infer<typeof listOrdersQuery>;
export type CancelOrderInput = z.infer<typeof cancelOrderBody>;
