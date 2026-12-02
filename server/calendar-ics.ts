import { createHash } from 'node:crypto';

export type CalendarFeed = {
  name: string;
  privateId: string;
  events: {
    id: string;
    title: string;
    description: string;
    status: string;
    modified: string;
    day: string;
    commission: string;
    project: string;
    responsible: string | null;
  }[];
};

const states: Record<string, string> = {
  pending: 'Pendiente',
  in_progress: 'En curso',
  blocked: 'Bloqueada',
};
const dateValue = (day: string) => day.replaceAll('-', '');
const timestamp = (date: string) => new Date(date).toISOString().replace(/[-:]|\.\d{3}/g, '');

function escapeText(text: string) {
  return text
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replaceAll('\\', '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[;,]/g, '\\$&');
}

function fold(line: string) {
  if (Buffer.byteLength(line) <= 75) return line;
  let bytes = 0;
  let result = '';
  for (const point of line) {
    const size = Buffer.byteLength(point);
    if (bytes + size > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += point;
    bytes += size;
  }
  return result;
}

export function calendarIcs(feed: CalendarFeed, origin: string) {
  const name = escapeText('Bandarlog · ' + feed.name);
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Bandarlog//Tareas//ES',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    'NAME:' + name,
    'X-WR-CALNAME:' + name,
  ];
  for (const task of feed.events) {
    const url = new URL('/g/' + encodeURIComponent(feed.privateId) + '/', origin);
    url.searchParams.set('task', task.id);
    // Calendar arithmetic in UTC, on a civil date already resolved in Europe/Madrid.
    const next = new Date(task.day + 'T00:00:00.000Z');
    next.setUTCDate(next.getUTCDate() + 1);
    const description = [
      task.project && 'Proyecto: ' + task.project,
      task.commission && 'Comisión: ' + task.commission,
      task.responsible && 'Responsable: ' + task.responsible,
      Object.hasOwn(states, task.status) && 'Estado: ' + states[task.status],
    ]
      .filter(Boolean)
      .join('\n');
    const text = [description, task.description, 'Abrir tarea en Bandarlog: ' + url.href]
      .filter(Boolean)
      .join('\n\n');
    lines.push(
      'BEGIN:VEVENT',
      'UID:' + createHash('sha256').update(task.id).digest('hex') + '@bandarlog',
      'DTSTAMP:' + timestamp(task.modified),
      'LAST-MODIFIED:' + timestamp(task.modified),
      'DTSTART;VALUE=DATE:' + dateValue(task.day),
      'DTEND;VALUE=DATE:' + dateValue(next.toISOString().slice(0, 10)),
      'SUMMARY:' + escapeText(task.title),
      'DESCRIPTION:' + escapeText(text),
      'URL:' + url.href,
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
