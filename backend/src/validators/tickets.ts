import { z } from 'zod';
import { ticketPriority, ticketStatus } from '../db/schema.js';
import { booleanFlag, paginationQuery } from './common.js';

export const createTicketBody = z.object({
  issue: z.string().trim().min(5, 'must be at least 5 characters').max(2000),
  priority: z.enum(ticketPriority.enumValues).optional(),
  conversationId: z.uuid().optional(),
});

export const listTicketsQuery = paginationQuery.extend({
  status: z.enum(ticketStatus.enumValues).optional(),
  priority: z.enum(ticketPriority.enumValues).optional(),
  /** true = only open / in-progress tickets. */
  unresolved: booleanFlag.optional(),
});

export const updateTicketBody = z
  .object({
    status: z.enum(ticketStatus.enumValues).optional(),
    priority: z.enum(ticketPriority.enumValues).optional(),
  })
  .refine((body) => body.status !== undefined || body.priority !== undefined, {
    message: 'Provide a status and/or a priority to update',
  });

export type CreateTicketInput = z.infer<typeof createTicketBody>;
export type ListTicketsQuery = z.infer<typeof listTicketsQuery>;
export type UpdateTicketInput = z.infer<typeof updateTicketBody>;
