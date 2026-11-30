import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { integrationCredentialRoutes } from '../server/integrations/credentials.js';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { analyzeIntegrationDocument } from '../server/integrations/analysis.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');

test('integration credentials are scoped to one group and provider and enforce analysis quotas and can be revoked', async () => {
  const db = new PGlite();
  try {
    await migrate(drizzle(db), { migrationsFolder: 'migrations' });
    const session = random();
    await db.exec(`
      insert into scout_groups(id,name) values ('p4-a','Synthetic A'), ('p4-b','Synthetic B');
      insert into users(group_id,id,name,email,role) values
        ('p4-a','p4-user','Synthetic','synthetic@example.test','member');
    `);
    await db.query(
      `insert into sessions(group_id,id,user_id,csrf,expires,absolute_expires_at)
       values ('p4-a',$1,'p4-user','synthetic',now()+interval '1 hour',now()+interval '1 hour')`,
      [hash(session)],
    );
    const run = async (group: string, query: string, params: string[]) =>
      db.transaction(async (tx) => {
        await tx.query("select set_config('bandarlog.group_id',$1,true)", [group]);
        await tx.exec('set local role bandarlog_user_app');
        const { rows } = await tx.query<{ value: unknown }>(query, params);
        return rows[0]?.value;
      });
    const issue = 'select bandarlog_api.integration_issue($1,$2,$3,$4,$5::boolean) as value';
    const exchange = 'select bandarlog_api.integration_exchange($1,$2,$3,$4) as value';
    const actor = 'select bandarlog_api.integration_actor($1,$2) as value';
    const revoke = 'select bandarlog_api.integration_revoke($1,$2) as value';
    const provider = 'google-docs';
    const code = random();
    const verifier = random();
    let token = random();
    const issueParams = [provider, session, hash(code), hash(verifier), 'false'];
    const exchangeParams = [provider, hash(code), verifier, hash(token)];
    assert.equal(await run('p4-a', issue, issueParams), false);
    await db.exec(
      "insert into bandarlog_api.integration_groups values ('p4-a','google-docs'), ('p4-b','google-docs')",
    );
    await assert.rejects(run('p4-a', 'select * from bandarlog_api.integration_connections', []), {
      code: '42501',
    });
    assert.equal(await run('p4-b', issue, issueParams), false);
    assert.equal(await run('p4-a', issue, issueParams), true);
    assert.equal(await run('p4-b', exchange, exchangeParams), null);
    assert.equal(await run('p4-a', exchange, [provider, hash(code), random(), hash(token)]), null);
    assert.deepEqual(
      (
        await Promise.all([
          run('p4-a', exchange, exchangeParams),
          run('p4-a', exchange, exchangeParams),
        ])
      ).sort(),
      ['connection:read', null],
    );
    assert.equal(await run('p4-a', actor, [provider, token]), 'p4-user');
    assert.equal(await run('p4-b', actor, [provider, token]), null);
    assert.equal(await run('p4-a', actor, ['other-provider', token]), null);
    assert.equal(await run('p4-a', actor, [provider, hash(token)]), null);
    assert.equal(await run('p4-b', revoke, [provider, session]), false);
    const reserve = `select jsonb_build_object('status',r.status,'reservation_id',r.reservation_id) as value from
      bandarlog_api.integration_reserve_analysis($1,$2,$3::integer,$4::integer) r`;
    const finish = 'select bandarlog_api.integration_finish_analysis($1,$2::uuid,$3) as value';
    assert.deepEqual(await run('p4-a', reserve, [provider, token, '1000', '100']), {
      status: 'unauthorized',
      reservation_id: null,
    });
    const analysisCode = random();
    assert.equal(
      await run('p4-a', issue, [provider, session, hash(analysisCode), hash(verifier), 'true']),
      true,
    );
    assert.deepEqual(await run('p4-a', reserve, [provider, token, '1000', '100']), {
      status: 'unauthorized',
      reservation_id: null,
    });
    token = random();
    assert.equal(
      await run('p4-a', exchange, [provider, hash(analysisCode), verifier, hash(token)]),
      'connection:read document:analyze',
    );
    const reservationParams = [provider, token, '1000', '100'];
    assert.deepEqual(await run('p4-b', reserve, reservationParams), {
      status: 'unauthorized',
      reservation_id: null,
    });
    assert.deepEqual(await run('p4-a', reserve, reservationParams), {
      status: 'unavailable',
      reservation_id: null,
    });
    await db.exec(`insert into bandarlog_api.integration_analysis_limits values
      ('google-docs',2,3,4,2,3,2000,100,1000000,2000000,2400,5000)`);
    assert.deepEqual(await run('p4-a', reserve, [provider, token, '2001', '100']), {
      status: 'too_large',
      reservation_id: null,
    });
    const reservations = (await Promise.all([
      run('p4-a', reserve, reservationParams),
      run('p4-a', reserve, reservationParams),
    ])) as { status: string; reservation_id: string }[];
    assert.deepEqual(reservations.map(({ status }) => status).sort(), ['limited', 'reserved']);
    const [first] = reservations.filter(({ status }) => status === 'reserved');
    const publish =
      'select bandarlog_api.integration_publish_proposals($1,$2,$3::uuid,array[$4::uuid]) as value';
    assert.equal(
      await run('p4-b', publish, [provider, token, first.reservation_id, randomUUID()]),
      false,
    );
    assert.equal(await run('p4-b', finish, [provider, first.reservation_id, 'completed']), false);
    assert.equal(await run('p4-a', finish, [provider, first.reservation_id, 'failed']), true);
    assert.equal(await run('p4-a', finish, [provider, first.reservation_id, 'completed']), false);
    assert.deepEqual(await run('p4-a', reserve, [provider, token, '1001', '100']), {
      status: 'limited',
      reservation_id: null,
    });
    const second = (await run('p4-a', reserve, reservationParams)) as {
      status: string;
      reservation_id: string;
    };
    assert.equal(second.status, 'reserved');
    assert.equal(await run('p4-a', finish, [provider, second.reservation_id, 'completed']), true);
    assert.deepEqual(await run('p4-a', reserve, reservationParams), {
      status: 'limited',
      reservation_id: null,
    });
    await db.exec(`
      update bandarlog_api.integration_analysis_limits set
        daily_user=5, daily_group=6, daily_provider=7, max_input_bytes=20000,
        daily_group_microusd=50000, daily_provider_microusd=50000;
      select set_config('bandarlog.group_id','p4-a',false);
      set role bandarlog_user_app;
    `);
    let publishedAnalysis: string | undefined;
    let publishedProposal: string | undefined;
    try {
      const document = {
        content: 'Logística se compromete a pedir presupuestos.',
        referenceDate: '2026-11-30',
        timeZone: 'Europe/Madrid',
      };
      await assert.rejects(
        analyzeIntegrationDocument(
          drizzle(db),
          {
            extract: async () => {
              throw new Error('Synthetic outage');
            },
          },
          { provider, bearer: token },
          document,
          { signal: AbortSignal.timeout(5000), maxOutputTokens: 100 },
        ),
        { status: 502, message: 'El proveedor de análisis no está disponible.' },
      );
      assert.deepEqual(
        (
          await analyzeIntegrationDocument(
            drizzle(db),
            { extract: async () => ({ items: [] }) },
            { provider, bearer: token },
            document,
            { signal: AbortSignal.timeout(5000), maxOutputTokens: 100 },
          )
        ).suggestions,
        [],
      );
      const app = express();
      app.use(express.json());
      let calls = 0;
      app.use(
        '/integrations',
        integrationCredentialRoutes(drizzle(db), {
          async extract(request) {
            calls++;
            assert.equal(request.maxOutputTokens, 100);
            return {
              items: [
                {
                  kind: 'commitment',
                  title: 'Pedir presupuestos',
                  projectName: null,
                  commissionName: null,
                  responsibleNames: [],
                  deadline: null,
                  description: null,
                  steps: [],
                  existingTaskReference: null,
                  excerpt: document.content,
                },
              ],
            };
          },
        }).external,
      );
      const server = app.listen(0, '127.0.0.1');
      try {
        await once(server, 'listening');
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        const url = `http://127.0.0.1:${address.port}/integrations/google-docs/analysis`;
        const post = (bearer: string) =>
          fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + bearer },
            body: JSON.stringify(document),
          });
        assert.equal((await post(random())).status, 401);
        const success = await post(token);
        assert.equal(success.status, 200);
        const result = await success.json();
        assert.match(result.analysisId, /^[a-f0-9-]{36}$/);
        assert.equal(result.suggestions.length, 1);
        assert.match(result.suggestions[0].id, /^[a-f0-9-]{36}$/);
        assert.equal(result.suggestions[0].excerpt, document.content);
        publishedAnalysis = result.analysisId;
        publishedProposal = result.suggestions[0].id;
        await assert.rejects(db.query('select * from bandarlog_api.integration_proposals'), {
          code: '42501',
        });
        assert.equal((await post(token)).status, 429);
        assert.equal(calls, 1);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    } finally {
      await db.exec('reset role');
    }
    assert.deepEqual(
      (
        await db.query(`
      select id, analysis_id from bandarlog_api.integration_proposals
      where expires_at > now() and expires_at <= now() + interval '24 hours'
    `)
      ).rows,
      [{ id: publishedProposal, analysis_id: publishedAnalysis }],
    );
    assert.equal(
      await run('p4-a', publish, [provider, token, publishedAnalysis!, randomUUID()]),
      false,
    );
    await db.exec(
      "update bandarlog_api.integration_connections set token_expires=now()-interval '1 second'",
    );
    assert.equal(await run('p4-a', actor, [provider, token]), null);
    await db.exec(
      "update bandarlog_api.integration_connections set token_expires=now()+interval '1 second'",
    );
    assert.equal(await run('p4-a', revoke, [provider, session]), true);
    assert.equal(await run('p4-a', actor, [provider, token]), null);
  } finally {
    await db.close();
  }
});
