import { z } from 'zod';

export const projectInput = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(300).default(''),
});

export const projectUpdateInput = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(300).optional(),
}).refine((value) => Object.keys(value).length > 0);
