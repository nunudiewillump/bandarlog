import { z } from 'zod';
import { taskInput } from '../task-input.js';
import { checklistStepTitle, maxChecklistSteps } from '../task-checklist.js';

const taskText = z.string().trim().min(1).max(200);
const description = z.string().max(5000);
const steps = z.array(checklistStepTitle).max(maxChecklistSteps);

export const integrationTask = z.strictObject({
  ...taskInput.shape,
  projectId: taskText,
  steps: steps.default([]),
});

export const analysisInput = z.strictObject({
  content: z
    .string()
    .min(1)
    .max(24_000)
    .refine((value) => Boolean(value.trim())),
  referenceDate: z.iso.date(),
  timeZone: z
    .string()
    .min(1)
    .max(100)
    .refine((zone) => {
      try {
        new Intl.DateTimeFormat('es', { timeZone: zone });
        return true;
      } catch {
        return false;
      }
    }),
});

export const extractedItem = z.strictObject({
  kind: z.enum(['commitment', 'pending_action', 'decision', 'proposal', 'discussion', 'completed']),
  title: taskText,
  projectName: taskText.nullable(),
  commissionName: taskText.nullable(),
  responsibleNames: z.array(taskText).max(20),
  deadline: z.iso.date().nullable(),
  description: description.nullable(),
  steps: steps.max(20),
  existingTaskReference: taskText.nullable(),
  excerpt: z.string().min(1).max(800),
});

export const extractionOutput = z.strictObject({
  items: z.array(extractedItem).max(20),
});
