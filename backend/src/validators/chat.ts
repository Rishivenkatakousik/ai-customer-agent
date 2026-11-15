import { z } from 'zod';

export const chatBody = z.object({
  /** Omit to start a new conversation. */
  conversationId: z.uuid().optional(),
  message: z.string().trim().min(1, 'is required').max(4000),
});

export const approvalBody = z.object({
  approved: z.boolean(),
});

export type ChatInput = z.infer<typeof chatBody>;
export type ApprovalInput = z.infer<typeof approvalBody>;
