import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('calendar delivery lease, revision and mappings are durable and tenant-fenced', async () => {
  const db = new PGlite();
  const binding = 'a'.repeat(64);
  const worker = '00000000-0000-4000-8000-000000000001';
  const stranger = '00000000-0000-4000-8000-000000000002';
  const op = '00000000-0000-4000-8000-000000000003';
  try {
    await db.exec(`
      CREATE SCHEMA bandarlog_api;
      CREATE ROLE bandarlog_user_app;
      CREATE ROLE bandarlog_group_app;
      CREATE ROLE bandarlog_http;
      CREATE ROLE bandarlog_runtime;
      CREATE ROLE bandarlog_delivery;
      GRANT USAGE ON SCHEMA bandarlog_api TO bandarlog_user_app,bandarlog_http,bandarlog_delivery;
      CREATE TABLE public.scout_groups(id text PRIMARY KEY, private_id text, name text,
        color_primary text, color_secondary text, plan text);
      CREATE TABLE public.users(group_id text, id text, disabled_at timestamptz, role text, PRIMARY KEY(group_id,id));
      CREATE TABLE public.sessions(group_id text,user_id text,id text,expires timestamptz,absolute_expires_at timestamptz);
      CREATE TABLE public.projects(group_id text,id text,archived text);
      CREATE TABLE public.commissions(group_id text,id text,deleted_at timestamptz,project_id text);
      CREATE TABLE public.members(group_id text,user_id text,commission_id text);
      CREATE TABLE public.project_members(group_id text,user_id text,project_id text);
      CREATE TABLE public.tasks(group_id text,id text,title text,due timestamptz,status text,deleted_at timestamptz,commission_id text);
      CREATE TABLE public.assignments(group_id text,task_id text,user_id text);
      CREATE TABLE bandarlog_api.calendar_subscriptions(group_id text,user_id text,preferences jsonb);
      CREATE FUNCTION bandarlog_api.actor() RETURNS jsonb
        LANGUAGE sql AS $$ SELECT current_setting('fixture.actor')::jsonb $$;
      CREATE FUNCTION bandarlog_api.calendar_scopes(p_group text,p_user text,p_manager boolean)
        RETURNS TABLE(commission_id text,project_id text,own_commission boolean,own_project boolean)
        LANGUAGE sql AS $$
          SELECT c.id,c.project_id,true,true FROM public.commissions c
          JOIN public.members m ON (c.group_id,c.id)=(m.group_id,m.commission_id)
          WHERE (m.group_id,m.user_id)=(p_group,p_user) AND c.deleted_at IS NULL
        $$;
      INSERT INTO public.scout_groups(id,plan) VALUES('g1','live'),('g2','live');
      INSERT INTO public.users VALUES('g1','u',null,'member'),('g2','u',null,'member');
      INSERT INTO public.projects VALUES('g1','p','false'),('g2','p','false');
      INSERT INTO public.commissions VALUES('g1','c',null,'p'),('g2','c',null,'p');
      INSERT INTO public.members VALUES('g1','u','c'),('g2','u','c');
      INSERT INTO public.tasks VALUES
        ('g1','x','Mi tarea','2028-01-03T22:00:00Z','pending',null,'c'),
        ('g2','x','Otro grupo','2028-01-03T22:00:00Z','pending',null,'c'),
        ('g1','y','No asignada','2028-01-03T22:00:00Z','pending',null,'c');
      INSERT INTO public.assignments VALUES('g1','x','u'),('g2','x','u');
    `);
    for (const migration of ['0063_calendar_provider_state','0064_calendar_provider_jobs'])
      await db.exec(await readFile(new URL('../migrations/' + migration + '.sql', import.meta.url), 'utf8'));
    await db.query(
      "INSERT INTO bandarlog_api.calendar_provider_connections(group_id,user_id,provider,binding,sealed_refresh_token) VALUES ('g1','u','google',$1,'sealed'),('g2','u','outlook',$2,'other')",
      [binding,'b'.repeat(64)]);
    await db.exec('SET ROLE bandarlog_user_app');
    await assert.rejects(() => db.query("SELECT bandarlog_api.calendar_provider_next('[\"google\"]')"));
    await db.exec('RESET ROLE; SET ROLE bandarlog_delivery');
    await assert.rejects(() => db.query('SELECT * FROM bandarlog_api.calendar_provider_connections'));
    const value = async <T>(query: string, values: unknown[] = []) =>
      (await db.query<{ value: T }>(query, values)).rows[0].value;
    const claim = (lease: string, providers = '["google"]') =>
      value<{groupId:string; leaseId:string}|null>(
        'SELECT bandarlog_api.calendar_provider_claim($1::jsonb,$2::uuid) AS value',[providers,lease]);
    const snapshot = (lease = worker) => value<any>(
      'SELECT bandarlog_api.calendar_provider_snapshot($1,$2::uuid) AS value',[binding,lease]);
    const write = (change: object, revision: string | null = null, lease = worker) => value<boolean>(
      'SELECT bandarlog_api.calendar_provider_write($1,$2::uuid,$3,$4::jsonb) AS value',
      [binding,lease,revision,JSON.stringify(change)]);
    const first = await claim(worker);
    assert.equal(first?.groupId,'g1');
    assert.equal(first?.leaseId,worker);
    assert.equal(await claim(stranger),null);
    assert.equal(await snapshot(stranger),null);
    const ready = await snapshot();
    assert.deepEqual(ready.desired,[{id:'x',title:'Mi tarea',day:'2028-01-03'}]);
    assert.deepEqual(ready.mappings,[]);
    assert.equal(await write({type:'reserveCalendar'},null,stranger),false);
    assert.equal(await write({type:'reserveCalendar'}),true);
    assert.equal(await write({type:'saveCalendar',calendarId:'primary'}),false);
    assert.equal(await write({type:'saveCalendar',calendarId:'bandarlog-id'}),true);
    assert.equal(await write({type:'allocateEvent',taskId:'x',operationId:op},ready.revision),true);
    assert.equal(await write({type:'markEventAttempt',taskId:'x',operationId:op,attempted:true},ready.revision),true);
    assert.equal(await write({type:'recordEvent',taskId:'x',operationId:op,remoteId:'remote-id',fingerprint:'c'.repeat(64)},ready.revision),true);
    assert.equal((await snapshot()).mappings[0].remoteId,'remote-id');
    await db.exec("RESET ROLE; UPDATE public.tasks SET status='done' WHERE (group_id,id)=('g1','x'); SET ROLE bandarlog_delivery");
    assert.equal(await value<boolean>('SELECT bandarlog_api.calendar_provider_fence($1,$2::uuid,$3) AS value',
      [binding,worker,ready.revision]),false);
    assert.equal(await write({type:'forgetEvent',taskId:'x',operationId:op},ready.revision),false);
    const updated = await snapshot();
    assert.deepEqual(updated.desired,[]);
    assert.equal(updated.mappings.length,1);
    assert.equal(await write({type:'forgetEvent',taskId:'x',operationId:op},updated.revision),true);
    assert.equal(await write({type:'finish',phase:'connected',reason:'synchronized',synchronized:true,
      keepPending:false,incrementFailures:false},updated.revision),true);
    assert.equal(await value('SELECT bandarlog_api.calendar_provider_next($1::jsonb) AS value',['["google"]']),null);
    await db.exec("RESET ROLE; UPDATE public.users SET disabled_at=now() WHERE (group_id,id)=('g1','u'); SET ROLE bandarlog_delivery");
    assert.equal((await claim(worker))?.groupId,'g1');
    assert.deepEqual(await snapshot(),{kind:'revoked'});
    assert.equal(await write({type:'reserveCalendar'}),false);
    assert.equal(await write({type:'finish',phase:'reauthorize',reason:'access_revoked',keepPending:false}),true);
    assert.equal(await claim(worker),null);
  } finally {
    await db.close();
  }
});
