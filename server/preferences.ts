import { z } from 'zod';
export const preferenceSchema = z.object({
  foundingAdmin: z.boolean().default(false),
  adminGuideCompleted: z.boolean().default(false),
  // Operator-provisioned and read-only via /api/profile; never grants any role or backend permissions.
  adminGuidePreview: z.boolean().default(false),
  forestEffects: z.boolean().default(true),
  notifications: z.boolean().default(true),
  evaluations: z.boolean().default(true),
  weekly: z.boolean().default(true),
  creation: z.boolean().default(true),
  updates: z.boolean().default(true),
  reminderDays: z.array(z.number().int().min(1).max(90)).max(10).default([7, 3]),
  onDue: z.boolean().default(true),
  overdueWeekly: z.boolean().default(true),
  overdueDaily: z.boolean().default(false),
});
export function preferences(value: string | unknown) {
  let input = value;
  if (typeof value === 'string') {
    try {
      input = JSON.parse(value);
    } catch {
      input = {};
    }
  }
  const parsed = preferenceSchema.safeParse(input);
  return parsed.success ? parsed.data : preferenceSchema.parse({});
}
const dayNumber = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Madrid',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  return Math.floor(Date.parse(parts + 'T00:00:00Z') / 86400000);
};
export function reminderEvents(
  due: string,
  status: string,
  p: ReturnType<typeof preferences>,
  at = new Date(),
) {
  if (!p.notifications || status === 'done') return [];
  const target = new Date(due),
    days = dayNumber(target) - dayNumber(at),
    result: { label: string; key: string }[] = [];
  if (target > at) {
    for (const before of new Set(p.reminderDays))
      if (days === before)
        result.push({ label: `Recordatorio · vence en ${before} días`, key: `before-${before}` });
  } else if (days > -7 && p.onDue) result.push({ label: 'Vencimiento', key: 'due' });
  if (days <= -7 && p.overdueWeekly)
    result.push({
      label: 'Recordatorio semanal · tarea vencida',
      key: `overdue-week-${Math.floor(-days / 7)}`,
    });
  if (target < at && p.overdueDaily)
    result.push({
      label: 'Recordatorio diario · tarea vencida',
      key: 'overdue-day-' + dayNumber(at),
    });
  return result;
}
