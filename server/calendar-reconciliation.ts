import { createHash } from 'node:crypto';
import type { CalendarDeadline } from './calendar-providers.js';

export type CalendarDesired = { id: string; title: string; day: string };
export type CalendarEventMapping = {
  taskId: string;
  // Held in durable storage before issuing POST; a new allocation is needed after a deletion.
  operationId: string;
  remoteId: string | null;
  fingerprint: string | null;
};

export type CalendarStep =
  | { kind: 'allocate'; taskId: string }
  | { kind: 'create'; event: CalendarDeadline; fingerprint: string }
  | { kind: 'update'; eventId: string; event: CalendarDeadline; fingerprint: string }
  | { kind: 'remove'; taskId: string; eventId: string }
  | { kind: 'resolvePending'; taskId: string; operationId: string };

export function calendarDesiredDeadline(task: CalendarDesired, operationId: string): CalendarDeadline {
  const nextDay = new Date(task.day + 'T00:00:00.000Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(task.day) || !Number.isFinite(+nextDay) ||
      nextDay.toISOString().slice(0, 10) !== task.day) throw Error('Invalid calendar task date');
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  return {
    taskId: task.id, operationId, title: task.title,
    startDate: task.day, endDateExclusive: nextDay.toISOString().slice(0, 10),
  };
}

/**
 * Input must be a complete, authorized snapshot, never a partial page or a failed read.
 * Removals come first. The worker must re-read on each batch, and persist the
 * mapping with a lease check after each upstream write.
 */
export function calendarReconciliation(
  desired: readonly CalendarDesired[],
  tracked: readonly CalendarEventMapping[],
  batchSize: number,
): CalendarStep[] {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100)
    throw Error('Invalid calendar batch size');
  const want = new Map(desired.map(task => [task.id, task]));
  const have = new Map(tracked.map(task => [task.taskId, task]));
  if (want.size !== desired.length || have.size !== tracked.length)
    throw Error('Ambiguous calendar snapshot');
  const steps: CalendarStep[] = [];
  for (const [taskId, mapping] of have) {
    if (want.has(taskId)) continue;
    steps.push(mapping.remoteId
      ? { kind: 'remove', taskId, eventId: mapping.remoteId }
      : { kind: 'resolvePending', taskId, operationId: mapping.operationId });
    if (steps.length === batchSize) return steps;
  }
  for (const [taskId, task] of want) {
    const mapping = have.get(taskId);
    if (!mapping) steps.push({ kind: 'allocate', taskId });
    else {
      const event = calendarDesiredDeadline(task, mapping.operationId);
      const fingerprint = createHash('sha256')
        .update(JSON.stringify([event.title, event.startDate, event.endDateExclusive])).digest('hex');
      if (!mapping.remoteId) steps.push({ kind: 'create', event, fingerprint });
      else if (mapping.fingerprint !== fingerprint)
        steps.push({ kind: 'update', eventId: mapping.remoteId, event, fingerprint });
    }
    if (steps.length === batchSize) break;
  }
  return steps;
}
