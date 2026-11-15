import { z } from 'zod';

/** Sent by the AI service as ingestion progresses. */
export const documentStatusBody = z.object({
  status: z.enum(['processing', 'ready', 'failed']),
  chunkCount: z.number().int().min(0).max(1_000_000).optional(),
  error: z.string().max(2000).optional(),
});

export type DocumentStatusInput = z.infer<typeof documentStatusBody>;
