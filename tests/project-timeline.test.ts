import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  calendarDay,
  formatDay,
  timelineTicks,
  groupTasks,
  intervalTracks,
  markerPeriod,
  orderGroup,
  summarizeTasks,
  taskDates,
} from '../src/project-timeline';
import type { Task } from '../src/types';

test('calendar days preserve stored dates and use Madrid for timestamps across midnight', () => {
  assert.equal(calendarDay('2026-10-24T22:05:00Z'), calendarDay('2026-10-25'));
  assert.equal(calendarDay('2026-10-25T22:05:00Z'), calendarDay('2026-10-25'));
  assert.equal(calendarDay(null), null);
  assert.equal(calendarDay('invalid'), null);
  assert.equal(formatDay(null), 'Sin fecha registrada');
});

test('timeline adapts to days, ISO weeks and calendar months', () => {
  const jan1 = calendarDay('2027-01-01')!;
  assert.deepEqual(timelineTicks(jan1, jan1 + 3, 600).ticks, [jan1, jan1 + 1, jan1 + 2, jan1 + 3]);
  assert.equal(timelineTicks(jan1, jan1 + 42, 735).ticks[0], calendarDay('2027-01-04'));
  const scale = timelineTicks(jan1, jan1 + 365, 800);
  assert.equal(scale.month, true);
  assert.ok(scale.ticks.every((tick) => new Date(tick * 86_400_000).getUTCDate() === 1));
});

const date = '2026-12-02';
const now = Date.parse(date + 'T12:00:00Z');
function task(id: string, status: string, due: string, completedAt: string | null = null): Task {
  return {
    id,
    title: id,
    commissionId: 'c',
    description: '',
    status,
    due,
    completedAt,
    completedBy: null,
    blockedReason: null,
    updatedAt: date,
  };
}

test('tasks use one primary calendar day across Madrid midnight, fallback and malformed dates', () => {
  const list = [
    task('early', 'done', '2026-12-04', '2026-12-01T23:10:00Z'),
    task('late', 'done', '2026-11-30', '2026-12-02T09:00:00Z'),
    task('same', 'done', '2026-12-02', '2026-12-02T20:00:00Z'),
    task('missing', 'done', '2026-12-02'),
    task('unknown', 'pending', '2026-02-31'),
    task('reopened', 'pending', '2026-12-02T20:00:00Z', '2026-11-30'),
  ];
  const buckets = groupTasks(list, 'day');
  assert.equal(buckets.length, 2);
  assert.deepEqual(buckets[0], {
    from: calendarDay(date),
    to: calendarDay(date),
    tasks: list.filter((t) => t.id !== 'unknown'),
  });
  assert.deepEqual(buckets[1], { from: null, to: null, tasks: [list[4]] });
  assert.equal(taskDates(list[5]).done, null);
  assert.equal(calendarDay('2026-12-02T23:59:00'), calendarDay(date));
});

test('semantic zoom groups consecutive dates in explicit calendar intervals, with exact breakdowns', () => {
  const list = [
    task('6-done', 'done', '2026-12-01'),
    task('5-in-progress', 'in_progress', '2026-12-04'),
    task('4-pending', 'pending', '2026-12-03'),
    task('3-late', 'pending', '2026-12-02'),
    task('2-blocked', 'blocked', '2026-12-01'),
    task('1-next-week', 'pending', '2026-12-07'),
  ];
  assert.equal(markerPeriod(45), 'day');
  assert.equal(markerPeriod(12), 'week');
  assert.equal(markerPeriod(4), 'month');
  assert.equal(markerPeriod(1), 'year');
  const [first, second] = groupTasks(list, 'week');
  assert.equal(first.from, calendarDay('2026-11-30'));
  assert.equal(first.to, calendarDay('2026-12-06'));
  assert.equal(second.from, calendarDay('2026-12-07'));
  assert.deepEqual(
    orderGroup(first.tasks, now).map((t) => t.id),
    ['2-blocked', '3-late', '4-pending', '5-in-progress', '6-done'],
  );
  assert.deepEqual(summarizeTasks(first.tasks, now), {
    counts: { pending: 2, in_progress: 1, blocked: 1, done: 1 },
    late: 2,
    attention: 2,
    percent: 20,
    total: 5,
  });
});

test('all twenty same-day tasks are preserved in a single bucket regardless of timestamp', () => {
  const tasks = Array.from({ length: 20 }, (_, i) =>
    task(String(i), 'pending', `2026-12-02T${String(i).padStart(2, '0')}:00:00Z`),
  );
  assert.deepEqual(groupTasks(tasks, 'day'), [
    { from: calendarDay(date), to: calendarDay(date), tasks },
  ]);
});

test('adjacent partial intervals avoid collisions without changing horizontal coordinates', () => {
  const monday = calendarDay('2026-11-30')!;
  const groups = groupTasks(
    [task('sunday', 'pending', '2026-11-29'), task('monday', 'pending', '2026-11-30')],
    'week',
  );
  const { markers, trackCount } = intervalTracks(
    groups,
    monday - 1,
    monday + 10,
    (day) => (day - monday) * 5,
  );
  assert.deepEqual(
    markers.map(({ x, slot }) => ({ x, slot })),
    [
      { x: -5, slot: 0 },
      { x: 15, slot: 1 },
    ],
  );
  assert.equal(trackCount, 2);
});
