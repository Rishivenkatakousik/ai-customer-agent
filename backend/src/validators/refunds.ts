import { z } from 'zod';
import { intId, intIdParam } from './common.js';

const isWholeCents = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;

export const createRefundBody = z.object({
  orderId: intId,
  reason: z.string().trim().min(3, 'must be at least 3 characters').max(1000),
  /** Defaults to the full order total. */
  amount: z.number().positive().max(99_999_999).refine(isWholeCents, 'must have at most 2 decimal places').optional(),
});

export const listRefundsQuery = z.object({
  orderId: intIdParam.optional(),
});

export const updateRefundBody = z.object({
  status: z.enum(['approved', 'rejected', 'processed']),
});

export type CreateRefundInput = z.infer<typeof createRefundBody>;
export type ListRefundsQuery = z.infer<typeof listRefundsQuery>;
export type UpdateRefundInput = z.infer<typeof updateRefundBody>;
