import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('calendar OAuth states expire, are single-use, and are scoped by actor, group, session and provider', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE SCHEMA bandarlog_api;
      CREATE ROLE bandarlog_user_app;
      CREATE ROLE bandarlog_group_app;
      CREATE ROLE bandarlog_http;
      CREATE ROLE bandarlog_runtime;
      GRANT USAGE ON SCHEMA bandarlog_api TO bandarlog_user_app,bandarlog_http;
      CREATE TABLE public.scout_groups(id text PRIMARY KEY, private_id text, name text,
        color_primary text, color_secondary text, plan text);
      CREATE TABLE public.users(group_id text, id text, disabled_at timestamptz, PRIMARY KEY(group_id,id));
      CREATE TABLE public.sessions(group_id text,user_id text,id text, expires timestamptz,
        absolute_expires_at timestamptz);
      CREATE FUNCTION bandarlog_api.actor() RETURNS jsonb
        LANGUAGE sql AS $$ SELECT current_setting('fixture.actor')::jsonb $$;
      INSERT INTO public.scout_groups VALUES
        ('g1','private-1','Group 1','#fff','#000','live'), ('g2','private-2','Group 2','#fff','#000','live');
      INSERT INTO public.users VALUES ('g1','a',null),('g1','b',null),('g2','a',null);
      INSERT INTO public.sessions VALUES
        ('g1','a',repeat('1',64),now()+interval '1 hour',now()+interval '2 hours'),
        ('g1','a',repeat('2',64),now()+interval '1 hour',now()+interval '2 hours'),
        ('g1','b',repeat('3',64),now()+interval '1 hour',now()+interval '2 hours'),
        ('g2','a',repeat('4',64),now()+interval '1 hour',now()+interval '2 hours');
    `);
    await db.exec(await readFile(new URL('../migrations/0063_calendar_provider_state.sql', import.meta.url), 'utf8'));
    const identify = async (group: string, id: string) => {
      await db.query("SELECT set_config('fixture.actor',$1,false)", [JSON.stringify({ group, id })]);
    };
    const state = 'a'.repeat(64);
    const consume = async (provider: string, session: string, hash = state) =>
      (await db.query<{ result: string | null }>(
        'SELECT bandarlog_api.calendar_provider_consume($1,$2,$3) AS result',
        [provider, session.repeat(64), hash],
      )).rows[0].result;
    const start = async (hash = state) =>
      db.query('SELECT bandarlog_api.calendar_provider_start($1,$2,$3,$4)',
        ['google', '1'.repeat(64), hash, 'sealed']);
    await identify('g1','a');
    await db.exec('SET ROLE bandarlog_user_app');
    await start();
    await assert.rejects(() => db.query('SELECT * FROM bandarlog_api.calendar_provider_states'));
    assert.equal(await consume('outlook','1'), null);
    assert.equal(await consume('google','2'), null);
    await identify('g1','b');
    assert.equal(await consume('google','3'), null);
    await identify('g2','a');
    assert.equal(await consume('google','4'), null);
    await db.exec('RESET ROLE; SET ROLE bandarlog_http');
    const group = await db.query<{ result: { privateId: string } }>(
      'SELECT bandarlog_api.calendar_provider_group($1,$2) AS result', ['google', state]);
    assert.equal(group.rows[0].result.privateId, 'private-1');
    await db.exec('RESET ROLE; SET ROLE bandarlog_user_app');
    await identify('g1','a');
    const connect = async (hash = state) => (await db.query<{ result: boolean }>(
      'SELECT bandarlog_api.calendar_provider_connect($1,$2,$3,$4) AS result',
      ['google', '1'.repeat(64), hash, 'sealed-refresh'],
    )).rows[0].result;
    assert.equal(await connect(), false);
    assert.equal(await consume('google','1'), 'sealed');
    assert.equal(await connect(), true);
    assert.equal(await connect(), false);
    await assert.rejects(() => db.query('SELECT * FROM bandarlog_api.calendar_provider_connections'));
    const status = (await db.query<{ result: Record<string, string> }>(
      'SELECT bandarlog_api.calendar_provider_connections_for_actor($1) AS result', ['1'.repeat(64)],
    )).rows[0].result;
    assert.deepEqual(status, { google: 'queued' });
    await db.query('SELECT bandarlog_api.calendar_provider_disconnect($1,$2)', ['google', '1'.repeat(64)]);
    assert.equal(await connect(), false);

    assert.equal(await consume('google','1'), null);
    await start();
    const newer = 'b'.repeat(64);
    await start(newer);
    assert.equal(await consume('google','1'), null);
    await db.exec("RESET ROLE; UPDATE bandarlog_api.calendar_provider_states SET expires_at=now()-interval '1 second'; SET ROLE bandarlog_user_app");
    assert.equal(await consume('google','1', newer), null);
    await start();
    await db.exec("RESET ROLE; UPDATE public.users SET disabled_at=now() WHERE (group_id,id)=('g1','a'); SET ROLE bandarlog_user_app");
    assert.equal(await consume('google','1'), null);
  } finally {
    await db.close();
  }
});
