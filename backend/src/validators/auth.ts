import { z } from 'zod';

const email = z.string().trim().toLowerCase().max(254).pipe(z.email('must be a valid email address'));

export const registerBody = z.object({
  name: z.string().trim().min(1, 'is required').max(100),
  email,
  password: z.string().min(8, 'must be at least 8 characters').max(128),
});

export const loginBody = z.object({
  email,
  password: z.string().min(1, 'is required').max(128),
});

export type RegisterInput = z.infer<typeof registerBody>;
export type LoginInput = z.infer<typeof loginBody>;
