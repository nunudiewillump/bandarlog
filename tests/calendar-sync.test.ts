import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { calendarIcs, type CalendarFeed } from '../server/calendar-ics';
import { calendarFeedRoutes } from '../server/calendar-sync';
import type { GlobalOperations } from '../server/global-operations';

const origin = 'https://bandarlog.example';
const task = {
  id: 'a&test',
  title: 'Árbol 🐒 '.repeat(30) + '\r\nBEGIN:VEVENT;falso,\\',
  description: 'Texto\rOtra línea',
  status: 'blocked',
  modified: '2026-03-20T14:15:16.123+01:00',
  day: '2026-12-31',
  commission: 'Botiquín',
  project: 'Campamento',
  responsible: 'María',
};
const baseFeed = { name: 'Grupo, Sur;', privateId: 'f'.repeat(32), events: [task] };
const unfold = (value: string) => value.replaceAll('\r\n ', '');
const digest = (raw: string) => createHash('sha256').update(raw).digest('hex');

test('RFC 5545 output folds UTF-8 by octets, escapes text, and keeps date-only events stable', () => {
  const ics = calendarIcs(baseFeed, origin);
  assert(ics.endsWith('END:VCALENDAR\r\n'));
  assert(ics.split('\r\n').every((line) => Buffer.byteLength(line) <= 75));
  assert(!ics.replaceAll('\r\n', '').includes('\n'));
  const unfolded = unfold(ics);
  assert(unfolded.includes('X-WR-CALNAME:Bandarlog · Grupo\\, Sur\\;'));
  assert.equal(unfolded.match(/^BEGIN:VEVENT$/gm)?.length, 1);
  assert(unfolded.includes('\\nBEGIN:VEVENT\\;falso\\,\\\\'));
  assert(unfolded.includes('DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101'));
  assert(unfolded.includes('LAST-MODIFIED:20260320T131516Z'));
  assert(unfolded.includes('Estado: Bloqueada'));
  assert(unfolded.includes('URL:' + origin + '/g/' + 'f'.repeat(32) + '/?task=a%26test'));
  const shifted = calendarIcs({ ...baseFeed, events: [{ ...task, day: '2026-03-29' }] }, origin);
  assert(shifted.includes('DTSTART;VALUE=DATE:20260329\r\nDTEND;VALUE=DATE:20260330'));
  assert.equal(shifted.match(/^UID:.*$/m)?.[0], ics.match(/^UID:.*$/m)?.[0]);
});

test('production feed accepts HTTPS on the canonical host and bounds repeated access', async () => {
  const app = express();
  app.set('trust proxy', 1);
  const token = '1'.repeat(64);
  let queries = 0;
  let requests = 0;
  const ops = {
    calendarFeed: async (hash: string) => {
      queries++;
      return hash === digest(token) ? baseFeed : null;
    },
    recordCalendar: async (data: { requests: number }) => {
      requests = data.requests;
    },
  } as unknown as GlobalOperations;
  const counters = calendarFeedRoutes(app, ops, origin, true);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const call = (proto: string, host = 'bandarlog.example') =>
    new Promise<number>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: (server.address() as AddressInfo).port,
          path: '/api/calendar/feed.ics?key=' + token,
          headers: { Host: host, 'X-Forwarded-Proto': proto },
        },
        (response) => {
          response.resume();
          response.on('end', () => resolve(response.statusCode!));
        },
      );
      req.on('error', reject).end();
    });
  try {
    assert.equal(await call('http'), 404);
    assert.equal(await call('https', 'legacy.example'), 404);
    assert.equal(queries, 0);
    for (let i = 0; i < 60; i++) assert.equal(await call('https'), 200);
    assert.equal(await call('https'), 429);
    assert.equal(queries, 60);
  } finally {
    await counters.flush();
    server.close();
  }
  assert.equal(requests, 60);
});

test('feed SQL enforces active membership, write privileges, live filters and credential revocation', async (t) => {
  const db = new PGlite();
  try {
    await migrate(drizzle(db), { migrationsFolder: 'migrations' });
    const bearer = '9'.repeat(64),
      raw = 'a'.repeat(64),
      rotated = 'b'.repeat(64);
    const selector = {
      assigned: true,
      commissions: false,
      projects: false,
      commissionIds: null,
      projectIds: null,
    };
    await db.exec(`
      INSERT INTO public.scout_groups(id,name) VALUES ('g1','Grupo Uno'),('g2','Grupo Dos');
      INSERT INTO public.users(group_id,id,name,email,role) VALUES
        ('g1','u1','Ana','same@example.test','member'),
        ('g1','u2','Bea','bea@example.test','member'),
        ('g2','u3','Ana','same@example.test','member');
      INSERT INTO public.projects(group_id,id,name) VALUES ('g1','p1','Proyecto Uno'),('g2','p2','Proyecto Dos');
      INSERT INTO public.commissions(group_id,id,project_id,name,description,icon) VALUES
        ('g1','c1','p1','Material','',''),('g1','c2','p1','Privada','',''),('g2','c3','p2','Externa','','');
      INSERT INTO public.members(group_id,id,commission_id,user_id,role) VALUES
        ('g1','m1','c1','u1','scouter'),('g1','m2','c1','u2','scouter'),('g2','m3','c3','u3','scouter');
      INSERT INTO public.project_members(group_id,id,project_id,user_id) VALUES ('g1','pm1','p1','u1');
      INSERT INTO public.sessions(group_id,id,user_id,expires,csrf) VALUES
        ('g1','${digest(bearer)}','u1',now()+interval '1 hour','csrf'),
        ('g2','${digest('8'.repeat(64))}','u3',now()+interval '1 hour','csrf');
      INSERT INTO public.tasks(group_id,id,commission_id,title,description,due,status,updated_at) VALUES
        ('g1','t1','c1','Primera','','2026-03-29T21:59:59Z','pending',now()),
        ('g1','t2','c1','Otra','','2026-03-29T21:59:59Z','blocked',now()),
        ('g1','t3','c2','Privada','','2026-03-29T21:59:59Z','pending',now()),
        ('g2','t4','c3','Externa','','2026-03-29T21:59:59Z','pending',now()),
        ('g1','t5','c1','Sin fecha','','infinity','pending',now());
      INSERT INTO public.assignments(group_id,id,task_id,user_id) VALUES ('g1','r1','t1','u1'),('g2','r2','t4','u3');
    `);
    async function settings(
      action: string,
      version: number,
      token: string | null,
      preferences: unknown = null,
      group = 'g1',
      session = bearer,
    ) {
      return db.transaction(async (tx) => {
        await tx.query(
          "select set_config('bandarlog.group_id',$1,true),set_config('bandarlog.session_token',$2,true)",
          [group, session],
        );
        await tx.exec('SET LOCAL ROLE bandarlog_user_app');
        const result = await tx.query<{ value: any }>(
          'select bandarlog_api.calendar_settings($1,$2,$3,$4) value',
          [action, version, token && digest(token), preferences],
        );
        return result.rows[0].value;
      });
    }
    async function getFeed(token: string, observe = false) {
      return db.transaction(async (tx) => {
        await tx.exec('SET LOCAL ROLE bandarlog_http');
        const result = await tx.query<{ value: CalendarFeed | null }>(
          'select bandarlog_api.calendar_feed($1,$2) value',
          [digest(token), observe],
        );
        return result.rows[0].value;
      });
    }
    const ids = async (token = raw) => (await getFeed(token))?.events.map((event) => event.id);
    assert.equal((await settings('read', 0, null)).enabled, false);
    assert.equal(await getFeed(raw), null);
    const enabled = await settings('enable', 0, raw, selector);
    assert.equal(enabled.version, 1);
    assert.equal(enabled.lastReadAt, null);
    assert.deepEqual(
      enabled.options.commissions.map((item: any) => item.id),
      ['c1'],
    );
    assert.equal(await settings('enable', 0, rotated, selector), null);
    await assert.rejects(settings('read', 0, null, null, 'g2'), { code: '42501' });
    assert.equal(await getFeed(digest(raw)), null);
    assert.deepEqual(await ids(), ['t1']);
    assert.equal((await getFeed(raw, true))?.events[0]?.day, '2026-03-29');
    const read = await settings('read', 0, null);
    assert(read.lastReadAt);
    await Promise.all([getFeed(raw, true), getFeed(raw, true)]);
    assert.equal((await settings('read', 0, null)).lastReadAt, read.lastReadAt);
    await settings('enable', 0, 'c'.repeat(64), selector, 'g2', '8'.repeat(64));
    assert.deepEqual(await ids('c'.repeat(64)), ['t4']);
    const all = await settings('save', 1, null, {
      ...selector,
      commissions: true,
      projects: true,
      projectIds: ['p1', 'p2'],
      commissionIds: ['c1', 'c2', 'c3'],
    });
    assert.deepEqual(all.preferences.projectIds, ['p1']);
    assert.deepEqual(all.preferences.commissionIds, ['c1']);
    assert.deepEqual(await ids(), ['t1', 't2']);
    const uid = unfold(calendarIcs((await getFeed(raw))!, origin)).match(/^UID:.*$/m)?.[0];
    await db.exec(
      "UPDATE public.tasks SET status='done',completed_at=now(),completed_by='u1' WHERE id='t1'",
    );
    assert.deepEqual(await ids(), ['t2']);
    await db.exec(
      "UPDATE public.tasks SET status='pending',completed_at=NULL,completed_by=NULL,due='2026-12-31T22:59:00Z' WHERE id='t1'; UPDATE public.assignments SET user_id='u2' WHERE id='r1'; UPDATE public.tasks SET deleted_at=now() WHERE id='t2'",
    );
    const current = (await getFeed(raw))!;
    assert.deepEqual(
      current.events.map(({ id, day, responsible }) => ({ id, day, responsible })),
      [{ id: 't1', day: '2026-12-31', responsible: 'Bea' }],
    );
    assert.equal(unfold(calendarIcs(current, origin)).match(/^UID:.*$/m)?.[0], uid);
    await db.exec("DELETE FROM public.members WHERE id='m1'");
    assert.deepEqual(await ids(), []);
    assert.equal((await settings('rotate', 2, rotated)).version, 3);
    assert.equal(await getFeed(raw), null);
    assert.deepEqual(await ids(rotated), []);
    assert.equal((await settings('disable', 3, null)).enabled, false);
    assert.equal(await getFeed(rotated), null);
    const newToken = 'd'.repeat(64);
    await settings('enable', 4, newToken, selector);
    await db.exec(
      "UPDATE public.users SET disabled_at=now() WHERE id='u1'; UPDATE public.users SET disabled_at=NULL WHERE id='u1'",
    );
    assert.equal(await getFeed(newToken), null);
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.exec('SET LOCAL ROLE bandarlog_http');
        await tx.query('select token_hash from bandarlog_api.calendar_subscriptions');
      }),
      { code: '42501' },
    );
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.exec('SET LOCAL ROLE bandarlog_identity');
        await tx.query('select bandarlog_api.calendar_feed($1,false)', [digest(raw)]);
      }),
      { code: '42501' },
    );
    await assert.rejects(db.query("select bandarlog_api.calendar_metrics('invalid')"), {
      code: '28000',
    });
    const result = await db.query<{ revoked: string | number; rotated: string | number }>(
      'select revoked,rotated from bandarlog_api.calendar_totals',
    );
    assert.equal(Number(result.rows[0].revoked), 2);
    assert.equal(Number(result.rows[0].rotated), 1);

    await db.exec(`
      INSERT INTO public.tasks(group_id,id,commission_id,title,description,due,status,updated_at)
      SELECT 'g2','bulk-'||n,'c3','Tarea '||n,repeat('Descripción 🐒 ',20),now(),'pending',now()
      FROM generate_series(1,1500) n;
    `);
    await settings('save', 1, null, { ...selector, commissions: true }, 'g2', '8'.repeat(64));
    const started = performance.now();
    const large = (await getFeed('c'.repeat(64)))!;
    const size = Buffer.byteLength(calendarIcs(large, origin));
    assert.equal(large.events.length, 1501);
    t.diagnostic(
      `Base local PGlite, consulta y serialización de ${large.events.length} eventos: ${Math.round(performance.now() - started)} ms, ${size} bytes ICS`,
    );
  } finally {
    await db.close();
  }
});
