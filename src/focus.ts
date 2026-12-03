import { deadlineDay } from './deadline';
import { projectSummariesOf, type Data, type Task, type User } from './types';
export const openTasks = (tasks: Task[]) => tasks.filter((task) => task.status !== 'done');
export function teamPendingTone(pending: number, total: number) {
  const ratio = total > 0 ? pending / total : 0;
  return ratio <= 0.3 ? 'green' : ratio <= 0.6 ? 'yellow' : 'red';
}
export function smartFocus(data: Data, user: User) {
  const assigned = new Set(
    data.assignments.filter((a) => a.userId === user.id).map((a) => a.taskId),
  );
  const personal = data.tasks.filter((task) => assigned.has(task.id));
  const global = ['admin', 'coordination'].includes(user.role);
  const ownCommissions = new Set(
    global
      ? data.commissions.map((c) => c.id)
      : data.members.filter((m) => m.userId === user.id).map((m) => m.commissionId),
  );
  const commissionTasks = data.tasks.filter((task) => ownCommissions.has(task.commissionId));
  const teamTasks = commissionTasks.filter((task) => !assigned.has(task.id));
  const teamOpen = openTasks(teamTasks);
  const personalOpen = openTasks(personal),
    commissionOpen = openTasks(commissionTasks);
  const projects = projectSummariesOf(data).filter((camp) => camp.open > 0);
  const level = personalOpen.length
    ? 'personal'
    : commissionOpen.length
      ? 'commissions'
      : projects.length
        ? 'projects'
        : 'clear';
  const candidates = level === 'personal' ? personalOpen : level === 'commissions' ? commissionOpen : [];
  const statusTieBreak = (task: Task) =>
    task.status === 'in_progress' ? 0 : task.status === 'blocked' ? 1 : 2;
  const featured = candidates
    .map((task) => ({
      task,
      day: Number.isFinite(Date.parse(task.due)) ? deadlineDay(task.due) : '9999-12-31',
    }))
    .sort((a, b) =>
      a.day.localeCompare(b.day) ||
      statusTieBreak(a.task) - statusTieBreak(b.task) ||
      a.task.id.localeCompare(b.task.id),
    )
    .slice(0, 3)
    .map(({ task }) => task);
  return {
    level,
    personal,
    personalOpen,
    teamTasks,
    teamOpen,
    commissionTasks,
    commissionOpen,
    featured,
    projects: projects.sort(
      (a, b) =>
        b.overdue - a.overdue ||
        b.blocked - a.blocked ||
        (a.nextDue || '').localeCompare(b.nextDue || ''),
    ),
    ownCommissions,
  };
}
