import { observePoolErrors } from '../../server/pool-errors';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createHmac } from 'node:crypto';
export async function exerciseServiceBoundary(owner: pg.Pool, url: string, secret: string) {
  const retiredTables = await owner.query(
    "select name from unnest(array['passkeys','passkey_accounts','passkey_challenges','passkey_recovery']) name where has_table_privilege('bandarlog_identity_app','public.'||name,'SELECT,INSERT,UPDATE,DELETE')",
  );
  assert.equal(retiredTables.rows.length, 0, 'identity has no access to retired credentials');
  const retiredFunctions = await owner.query(
    "select name from unnest(array['passkey_actor(text,boolean)','identity_actor_id()','record_passkey_event(text)','clear_recovery(text)','consume_recovery(text,text)','remove_passkey(text,text)']) name where has_function_privilege('bandarlog_identity_app','bandarlog_api.'||name,'EXECUTE')",
  );
  assert.equal(
    retiredFunctions.rows.length,
    0,
    'retired authentication capabilities are not executable',
  );

  const scheduling = await owner.query(
    `select tgname, has_function_privilege('bandarlog_group_app', tgfoid, 'EXECUTE') as direct
     from pg_trigger where tgfoid = 'bandarlog_api.schedule_evaluation()'::regprocedure
     and tgenabled in ('O', 'A') order by tgname`,
  );
  assert.deepEqual(scheduling.rows, [
    { tgname: 'evaluation_publication', direct: false },
    { tgname: 'evaluation_rescheduled', direct: false },
  ]);

  const unsafe = await owner.query(
    `select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='bandarlog_api' and p.prosecdef and (not coalesce(p.proconfig @> array['search_path=pg_catalog'],false) or exists(select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE'))`,
  );
  assert.deepEqual(
    unsafe.rows,
    [],
    'Delegated owner functions require a fixed safe search_path and no PUBLIC execution',
  );
  const runtimeUrl = new URL(url);
  runtimeUrl.username = 'bandarlog_http';
  runtimeUrl.password = '';
  const idleErrors: { code: string }[] = [];
  const recovering = observePoolErrors(
    new pg.Pool({ connectionString: runtimeUrl.toString(), max: 1 }),
    (e) => idleErrors.push(e),
  );
  try {
    const idle = await recovering.connect();
    const pid = (await idle.query('select pg_backend_pid() as id')).rows[0].id;
    idle.release();
    await owner.query('select pg_terminate_backend($1)', [pid]);
    const end = Date.now() + 5000;
    while (!idleErrors.length && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    assert.equal(idleErrors[0]?.code, '57P01');
    assert.equal(
      (await recovering.query('select current_user as name')).rows[0].name,
      'bandarlog_http',
    );
  } finally {
    await recovering.end();
  }
  const group = (
    await owner.query("select id from scout_groups where id like '%' and id<>'rosales-702' limit 1")
  ).rows[0].id;
  const deadline = String(Math.floor(Date.now() / 1000) + 300);
  const proof = createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(group + '\n' + deadline)
    .digest('hex');
  for (const role of ['http', 'identity', 'delivery']) {
    const uri = new URL(url);
    uri.username = 'bandarlog_' + role;
    uri.password = '';
    const c = new pg.Client({ connectionString: uri.toString() });
    await c.connect();
    try {
      await assert.rejects(c.query('select * from bandarlog_api.context_key'), { code: '42501' });
      if (role === 'http') {
        for (const q of [
          'select bandarlog_api.job_groups(false,true)',
          "select bandarlog_api.request_group('x','{}','{}')",
          'select bandarlog_api.claim_platform_mail()',
          "select bandarlog_api.push_keys('x','y')",
          'set role bandarlog_identity_app',
          'set role bandarlog_delivery_app',
        ])
          await assert.rejects(c.query(q), { code: '42501' });
      } else {
        const run = async (q: string, args: unknown[] = []) => {
          await c.query('begin');
          try {
            await c.query(
              "select set_config('bandarlog.group_id',$1,true),set_config('bandarlog.context_deadline',$2,true),set_config('bandarlog.context_proof',$3,true)",
              [group, deadline, proof],
            );
            await c.query('set local role bandarlog_' + role + '_app');
            const r = await c.query(q, args);
            await c.query('commit');
            return r;
          } catch (e) {
            await c.query('rollback');
            throw e;
          }
        };
        await assert.rejects(run('set local role bandarlog_group_app'), { code: '42501' });
        const uid = (await owner.query('select id from users where group_id=$1 limit 1', [group]))
          .rows[0].id;
        if (role === 'identity') {
          // The new routing origin needs its own transaction-bound proof, while
          // NULL remains compatible with the old issuer during a rolling deploy.
          for (const kind of ['old', 'signed', 'missing', 'tampered'] as const) {
            await c.query('begin');
            try {
              await c.query(
                "select set_config('bandarlog.group_id',$1,true),set_config('bandarlog.context_deadline',$2,true),set_config('bandarlog.context_proof',$3,true)",
                [group, deadline, proof],
              );
              await c.query('set local role bandarlog_identity_app');
              const xid = (await c.query('select txid_current()::text id')).rows[0].id;
              const id = '5'.repeat(64),
                expires = new Date(Date.now() + 60000);
              const mac = (parts: string[]) =>
                createHmac('sha256', Buffer.from(secret, 'hex'))
                  .update(parts.join('\n'))
                  .digest('hex');
              await c.query("select set_config('bandarlog.identity_proof',$1,true)", [
                mac([
                  'google_states',
                  group,
                  xid,
                  id,
                  'browser',
                  'nonce',
                  'verifier',
                  String(expires.getTime()),
                  '',
                ]),
              ]);
              if (kind === 'signed' || kind === 'tampered')
                await c.query("select set_config('bandarlog.oauth_origin_proof',$1,true)", [
                  mac(['google_state_origin', group, xid, id, 'https://bandarlog.app']),
                ]);
              const insert = () =>
                c.query(
                  "insert into google_states(group_id,id,browser,nonce,verifier,expires,return_origin) values($1,$2,'browser','nonce','verifier',$3,$4)",
                  [
                    group,
                    id,
                    expires,
                    kind === 'old'
                      ? null
                      : kind === 'tampered'
                        ? 'https://evil.example'
                        : 'https://bandarlog.app',
                  ],
                );
              if (kind === 'missing' || kind === 'tampered')
                await assert.rejects(insert(), {
                  code: '42501',
                  message: 'invalid return origin authority',
                });
              else assert.equal((await insert()).rowCount, 1);
            } finally {
              await c.query('rollback');
            }
          }
          await assert.rejects(
            run(
              "insert into sessions(group_id,id,user_id,csrf,expires,absolute_expires_at) values($1,$2,$3,'x',now()+interval '1 day',now()+interval '2 days')",
              [group, '1'.repeat(64), uid],
            ),
            { code: '42501' },
          );
          await assert.rejects(
            run(
              "insert into tokens(group_id,id,email,expires) values($1,$2,'synthetic@example.test',now()+interval '1 day')",
              [group, '2'.repeat(64)],
            ),
            { code: '42501' },
          );
          await assert.rejects(run("update users set role='admin' where id=$1", [uid]), {
            code: '42501',
          });
          await assert.rejects(c.query('select bandarlog_api.claim_platform_mail()'), {
            code: '42501',
          });
          await assert.rejects(c.query("select bandarlog_api.push_keys('x','y')"), {
            code: '42501',
          });
          await assert.rejects(
            c.query("select bandarlog_api.request_group_proof($1,'{}','{}','forged')", [
              '3'.repeat(64),
            ]),
            { code: '42501' },
          );
          const registrationHash = '3'.repeat(64),
            input = '{"email":"synthetic@example.test"}',
            mail = '{}';
          const until = Date.now() + 30000;
          const issuance = createHmac('sha256', Buffer.from(secret, 'hex'))
            .update(['registration-v2', registrationHash, String(until), input, mail].join('\n'))
            .digest('hex');
          for (const args of [
            [registrationHash, input + ' ', mail, until, issuance],
            [registrationHash, input, '{"subject":"altered"}', until, issuance],
            [registrationHash, input, mail, until - 60000, issuance],
            ['4'.repeat(64), input, mail, until, issuance],
          ])
            await assert.rejects(
              c.query('select bandarlog_api.request_group_proof_v2($1,$2,$3,$4,$5)', args),
              { code: '42501' },
            );
          await assert.rejects(run('select avatar_url from users'), { code: '42501' });
        } else {
          for (const q of [
            'select * from sessions',
            'select * from tokens',
            'select * from auth_challenges',
            'select * from google_states',
            "update users set role='admin'",
            'select * from group_registrations',
          ])
            await assert.rejects(run(q), { code: '42501' });
          assert.ok((await run('select id from tasks')).rowCount! >= 0);
        }
      }
    } finally {
      await c.end();
    }
  }
}
