import { z } from 'zod';

const text = z.string().trim().min(1).max(200);

export const taskInput = z.object({
  title: text,
  commissionId: text,
  description: z.string().max(5000).default(''),
  due: z.iso.datetime({ offset: true }),
  responsibleIds: z.array(text).min(1).max(100),
});
