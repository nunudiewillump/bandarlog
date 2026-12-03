import { z } from 'zod';
import { storedProjectTypes } from '../shared/project-types.js';
import { projectIconColors } from '../shared/project-icon-colors.js';
export const projectTypeInput = z
  .enum(storedProjectTypes)
  .nullable()
  .transform((value) => value ?? 'general');
export const projectIconColorInput = z.enum(projectIconColors).nullable();
