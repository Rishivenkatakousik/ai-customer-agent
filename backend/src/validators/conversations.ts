import { z } from 'zod';

export const escalateBody = z.object({
  reason: z.string().trim().min(1).max(1000).default('Escalated to human support'),
});

export type EscalateInput = z.infer<typeof escalateBody>;
