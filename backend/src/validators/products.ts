import { z } from 'zod';
import { paginationQuery } from './common.js';

export const listProductsQuery = paginationQuery.extend({
  search: z.string().trim().min(1).max(100).optional(),
  category: z.string().trim().min(1).max(50).optional(),
});

export type ListProductsQuery = z.infer<typeof listProductsQuery>;
