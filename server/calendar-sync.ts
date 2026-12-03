import { createHash, randomBytes } from 'node:crypto';
import type { Express } from 'express';
import { rateLimit } from 'express-rate-limit';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CalendarSettings } from '../shared/calendar-sync.js';
import type { Database } from './db.js';
import type { GlobalOperations } from './global-operations.js';
import { calendarIcs } from './calendar-ics.js';
import { sessionContext } from './session-context.js';
import { measureRequests } from './metrics.js';

const endpoint = '/api/calendar/feed.ics';
// A group-scoped alias lets the installed iOS web app navigate to the ICS
// without asking WebKit to open an out-of-scope Safari sheet.
const scopedEndpoint = /^\/g\/([a-f0-9]{32})\/api\/calendar\/feed\.ics$/;
const settings = '/api/calendar/settings';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const ids = z.array(z.string().min(1).max(128)).max(500).nullable();
const preferences = z.strictObject({
  assigned: z.boolean(),
  commissions: z.boolean(),
  projects: z.boolean(),
  commissionIds: ids,
  projectIds: ids,
});
const version = z.number().int().min(0).max(2147483647);
const mutation = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('enable'), version, preferences }),
  z.strictObject({ action: z.literal('save'), version, preferences }),
  z.strictObject({ action: z.literal('rotate'), version }),
  z.strictObject({ action: z.literal('disable'), version }),
]);

export function calendarOptions(dev: boolean) {
  return dev
    ? process.env.CALENDAR_SYNC_ENABLED !== 'false'
    : process.env.CALENDAR_SYNC_ENABLED === 'true';
}

export function calendarSettingsRoutes(
  app: Express,
  db: Database,
  origin: string,
  localContext: boolean,
) {
  async function run(action: string, version: number, tokenHash: string | null, input: unknown) {
    const query = sql`select bandarlog_api.calendar_settings(
      ${action},${version},${tokenHash},${input ? JSON.stringify(input) : null}::jsonb) as value`;
    const result = localContext
      ? await db.transaction(async (tx) => {
          await tx.execute(
            sql`select set_config('bandarlog.session_token',${sessionContext.getStore() || ''},true)`,
          );
          return tx.execute(query);
        })
      : await db.execute(query);
    return result.rows[0]?.value as CalendarSettings | null;
  }
  app.get(settings, async (_q, r) => {
    const reply = await run('read', 0, null, null);
    if (!reply)
      return r.status(404).json({ error: 'Calendarios no está disponible en este grupo.' });
    r.json(reply);
  });
  app.post(settings, async (q, r) => {
    const input = mutation.parse(q.body);
    const token = ['enable', 'rotate'].includes(input.action)
      ? randomBytes(32).toString('hex')
      : null;
    const reply = await run(
      input.action,
      input.version,
      token && hash(token),
      'preferences' in input ? input.preferences : null,
    );
    if (!reply)
      return r
        .status(409)
        .json({ error: 'La configuración ha cambiado. Vuelve a abrir Calendarios.' });
    if (token) {
      const url = new URL(endpoint, origin);
      url.searchParams.set('key', token);
      reply.subscriptionUrl = url.href;
    }
    r.json(reply);
  });
}

const emptyCounters = () => ({
  requests: 0,
  errors: 0,
  notModified: 0,
  generated: 0,
  ms: 0,
  bytes: 0,
});

export function calendarFeedRoutes(
  site: Express,
  ops: GlobalOperations,
  origin: string,
  production: boolean,
) {
  let counters = emptyCounters();
  let active = 0;
  // Bound memory and only remember successful credentials, as hashes.
  // IP limits and the concurrency guard also cover unknown credentials.
  const linkBudget = new Map<string, { until: number; count: number }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!counters.requests) return pending;
    const batch = counters;
    counters = emptyCounters();
    pending = pending
      .then(() => ops.recordCalendar(batch))
      .catch(() => {
        // An uncertain commit must not duplicate a batch. Metrics are approximate.
        console.error({ event: 'calendar.metrics.failed' });
      });
    return pending;
  };
  const expectedHost = new URL(origin).host;
  const rate = rateLimit({
    windowMs: 5 * 60_000,
    limit: 3000,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  });
  site.all(
    [endpoint, scopedEndpoint],
    measureRequests,
    (q, r, next) => {
      r.set({
        'Cache-Control': 'private, no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
      });
      if (!['GET', 'HEAD'].includes(q.method)) return r.set('Allow', 'GET, HEAD').sendStatus(405);
      if (production && (!q.secure || q.get('host')?.toLowerCase() !== expectedHost))
        return r.sendStatus(404);
      rate(q, r, next);
    },
    async (q, r) => {
      const token = q.query.key;
      if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return r.sendStatus(404);
      const key = hash(token);
      const now = Date.now();
      const entry = linkBudget.get(key);
      if (entry && entry.until > now) {
        if (entry.count >= 60)
          return r
            .set('Retry-After', String(Math.ceil((entry.until - now) / 1000)))
            .sendStatus(429);
        entry.count++;
      }
      if (active >= 16) return r.set('Retry-After', '15').sendStatus(503);
      const start = performance.now();
      active++;
      counters.requests++;
      try {
        const scope = scopedEndpoint.exec(q.path)?.[1];
        const feed = await ops.calendarFeed(key, q.method === 'GET');
        if (!feed) {
          linkBudget.delete(key);
          return r.sendStatus(404);
        }
        if (scope && feed.privateId !== scope) return r.sendStatus(404);
        const current = linkBudget.get(key);
        if (!current || current.until <= now) {
          if (!current && linkBudget.size >= 4096)
            linkBudget.delete(linkBudget.keys().next().value!);
          linkBudget.set(key, { until: now + 5 * 60_000, count: 1 });
        }
        const body = calendarIcs(feed, origin);
        const length = Buffer.byteLength(body);
        const etag = '"' + hash(body) + '"';
        counters.generated++;
        counters.ms += Math.round(performance.now() - start);
        r.set('ETag', etag);
        const conditions = q.get('If-None-Match')?.split(',') ?? [];
        if (
          conditions.some((tag) => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === etag)
        ) {
          counters.notModified++;
          return r.status(304).end();
        }
        r.set({
          'Content-Type': 'text/calendar; charset=utf-8',
          'Content-Disposition': 'inline; filename="bandarlog.ics"',
          'Content-Length': String(length),
        });
        if (q.method === 'HEAD') return r.end();
        counters.bytes += length;
        return r.end(body);
      } catch {
        counters.errors++;
        console.error({ event: 'calendar.feed.failed' });
        return r.sendStatus(500);
      } finally {
        active--;
        // Only after authorized or failed generation. Random invalid tokens cannot
        // force telemetry writes or poll the database after traffic subsides.
        if ((counters.generated || counters.errors) && !timer) {
          timer = setTimeout(() => void flush(), 60_000);
          timer.unref();
        }
      }
    },
  );
  return { flush };
}
