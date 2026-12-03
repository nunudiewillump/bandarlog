import { overdueAt, type Task } from './types';

const day = 86_400_000;
const zone = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Madrid',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function calendarDay(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const source = /^(\d{4}-\d{2}-\d{2})(?=$|T| )/.exec(value)?.[1];
  if (source && new Date(source).toISOString().slice(0, 10) !== source) return null;
  const local =
    source && /^(?:$|[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$)/.test(value.slice(source.length));
  return Date.parse(local ? source : zone.format(date)) / day;
}

export function timelineTicks(start: number, end: number, width: number) {
  const daysPerLabel = (end - start) / Math.max(1, Math.floor(width / 105));
  const ticks: number[] = [];
  const pixelsPerDay = width / Math.max(1, end - start);
  if (pixelsPerDay >= 29 || daysPerLabel <= 7) {
    const step = pixelsPerDay >= 54 ? 1 : pixelsPerDay >= 29 ? 2 : 7;
    const first = step === 7 ? periodFor(start + 6, 'week').from : start;
    for (let n = first; n <= end; n += step) ticks.push(n);
    return { ticks, month: false };
  }
  const cursor = new Date(start * day);
  const monthStep = Math.max(1, Math.ceil(daysPerLabel / 30));
  cursor.setUTCDate(1);
  if (+cursor / day < start) cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  for (; +cursor / day <= end; cursor.setUTCMonth(cursor.getUTCMonth() + monthStep))
    ticks.push(+cursor / day);
  return { ticks, month: true };
}

const dateLabel = new Intl.DateTimeFormat('es-ES', { timeZone: 'UTC', dateStyle: 'medium' });
const monthLabel = new Intl.DateTimeFormat('es-ES', {
  timeZone: 'UTC',
  month: 'short',
  year: 'numeric',
});
const tickLabel = new Intl.DateTimeFormat('es-ES', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
});
export const formatDay = (value: number | null) =>
  value === null ? 'Sin fecha registrada' : dateLabel.format(value * day);
export const formatTick = (value: number, month: boolean) =>
  (month ? monthLabel : tickLabel).format(value * day);

export const taskStates = ['pending', 'in_progress', 'blocked', 'done'] as const;
export type TaskState = (typeof taskStates)[number];
export type TimelinePeriod = 'day' | 'week' | 'month' | 'year';

export function taskDates(task: Task) {
  const due = calendarDay(task.due);
  const done = task.status === 'done' ? calendarDay(task.completedAt) : null;
  return { due, done, primary: done ?? due };
}

export function markerPeriod(pixelsPerDay: number): TimelinePeriod {
  if (pixelsPerDay >= 38) return 'day';
  if (pixelsPerDay >= 5) return 'week';
  if (pixelsPerDay >= 1.25) return 'month';
  return 'year';
}

function periodFor(value: number, period: TimelinePeriod) {
  if (period === 'day') return { from: value, to: value };
  if (period === 'week') {
    const from = value - ((((value + 3) % 7) + 7) % 7);
    return { from, to: from + 6 };
  }
  const date = new Date(value * day);
  date.setUTCDate(1);
  if (period === 'year') date.setUTCMonth(0);
  const from = +date / day;
  date.setUTCMonth(date.getUTCMonth() + (period === 'year' ? 12 : 1));
  return { from, to: +date / day - 1 };
}

export function summarizeTasks(tasks: readonly Task[], now: number) {
  const counts = { pending: 0, in_progress: 0, blocked: 0, done: 0 };
  let late = 0;
  let attention = 0;
  for (const task of tasks) {
    counts[task.status as TaskState]++;
    const expired = overdueAt(task, now);
    if (expired) late++;
    if (expired || task.status === 'blocked') attention++;
  }
  return {
    counts,
    late,
    attention,
    total: tasks.length,
    percent: tasks.length ? Math.round((counts.done / tasks.length) * 100) : 0,
  };
}

export type TaskGroup = {
  from: number | null;
  to: number | null;
  tasks: Task[];
};

export function groupTasks(tasks: readonly Task[], period: TimelinePeriod): TaskGroup[] {
  const groups = new Map<number | null, TaskGroup>();
  for (const task of tasks) {
    const primary = taskDates(task).primary;
    const { from, to } = primary === null ? { from: null, to: null } : periodFor(primary, period);
    let group = groups.get(from);
    if (!group) {
      group = { from, to, tasks: [] };
      groups.set(from, group);
    }
    group.tasks.push(task);
  }
  return [...groups.values()];
}

export function orderGroup(tasks: readonly Task[], now: number) {
  function priority(task: Task) {
    if (task.status === 'blocked') return 0;
    if (overdueAt(task, now)) return 1;
    return task.status === 'pending' ? 2 : task.status === 'in_progress' ? 3 : 4;
  }
  return [...tasks].sort((a, b) => priority(a) - priority(b) || a.id.localeCompare(b.id));
}

export function groupLabel({ from, to }: Pick<TaskGroup, 'from' | 'to'>) {
  if (from === null || to === null) return 'Sin fecha';
  return from === to ? formatDay(from) : `${formatDay(from)} – ${formatDay(to)}`;
}

export function minorTimelineTicks(start: number, end: number, pixelsPerDay: number) {
  if (pixelsPerDay < 3) return [];
  const step = pixelsPerDay >= 16 ? 1 : 7;
  const first = step === 1 ? start : periodFor(start + 6, 'week').from;
  const ticks = [];
  for (let tick = first; tick <= end; tick += step) ticks.push(tick);
  return ticks;
}

export function intervalTracks(
  groups: readonly TaskGroup[],
  start: number,
  end: number,
  position: (day: number) => number,
) {
  const positions: number[] = [];
  const markers = groups
    .filter((group) => group.from !== null && group.to !== null)
    .sort((a, b) => a.from! - b.from!)
    .map((group) => {
      const x = position((Math.max(start, group.from!) + Math.min(end, group.to!)) / 2);
      // A partial interval at either end can be narrower than a marker.
      const free = positions.findIndex((previous) => x - previous >= 36);
      const slot = free === -1 ? positions.length : free;
      positions[slot] = x;
      return { group, x, slot };
    });
  return { markers, trackCount: Math.max(1, positions.length) };
}
