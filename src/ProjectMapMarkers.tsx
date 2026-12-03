import { Check, Minus } from 'lucide-react';
import type { CSSProperties } from 'react';
import { labels } from './types';
import { groupLabel, summarizeTasks, taskStates, type TaskGroup } from './project-timeline';

export const stateNames = {
  pending: 'Pendientes',
  in_progress: 'En curso',
  blocked: 'Bloqueadas',
  done: 'Terminadas',
};

export function TaskSymbol({ status }: { status: string }) {
  return (
    <span className="pm-symbol" data-status={status} aria-hidden="true">
      {status === 'done' && <Check size={11} strokeWidth={3} />}
      {status === 'blocked' && <Minus size={10} strokeWidth={3} />}
    </span>
  );
}

export function groupBreakdown(group: TaskGroup, now: number) {
  const { counts, late } = summarizeTasks(group.tasks, now);
  return [
    ...taskStates
      .filter((state) => counts[state])
      .map(
        (state) =>
          `${counts[state]} ${(counts[state] === 1 ? labels[state] : stateNames[state]).toLowerCase()}`,
      ),
    `${late} ${late === 1 ? 'vencida' : 'vencidas'}`,
  ].join(' · ');
}

export function GroupRing({ group, now }: { group: TaskGroup; now: number }) {
  const { counts, total, late } = summarizeTasks(group.tasks, now);
  let angle = 0;
  const segments = taskStates.flatMap((state) => {
    if (!counts[state]) return [];
    const start = angle;
    angle += (counts[state] / total) * 100;
    return [`var(--pm-${state}) ${start}% ${angle}%`];
  });
  return (
    <span
      className="pm-ring"
      aria-hidden="true"
      data-late={late > 0}
      style={{ '--pm-ring-fill': `conic-gradient(${segments.join(', ')})` } as CSSProperties}
    >
      <span>{total}</span>
    </span>
  );
}

export const groupDescription = (group: TaskGroup, now: number) =>
  `${groupLabel(group)} · ${group.tasks.length} ${group.tasks.length === 1 ? 'tarea' : 'tareas'} · ${groupBreakdown(group, now)}`;
